"""Task Celery de consolidacion de memoria semantica + procedural (M8 Ola 2).

Reglas no negociables (ADR-010 + critica adversarial M8):

1. Solo encolada cuando el modelo del modo escribe memoria (alias agente) o cuando la
   persona pide recordar algo o contesta una oferta de recordarlo. El caller
   (``ChatService.run_turn`` en el endpoint) ya filtra; esta task no re-chequea.
2. La task NUNCA esta en el path de respuesta: ``ChatService.run_turn`` encola con
   ``.delay()`` DESPUES del commit (M10 Ola 0); la escritura ocurre aqui,
   en el worker Celery, de forma async.
3. NUNCA episodica: ``layer`` = ``semantic`` | ``procedural`` solamente.
   El ``session_id`` ES el ``ChatSession.id`` real (M9 + M10 Ola 0): se parsea
   a ``UUID`` y se propaga como ``source_session_id`` (FK a ``sessions.id``,
   ``ondelete=SET NULL``) en el ADD semantic (M10 Ola 1). El enqueue es
   post-commit (Ola 0), asi que la fila de ``sessions`` ya existe -> sin race FK.
4. Serializacion 100% JSON: la firma de la task es solo strings/primitivos.
   El worker RECONSTRUYE todas sus deps in-process desde ``get_settings()`` y
   cierra los clientes que armo al terminar cada intento (``_aclose_quietly``).
   El engine de DB usa ``NullPool`` obligatorio (sin el, reusar conexiones
   entre event loops distintos da 'Future attached to a different loop').
5. Parseo defensivo heredado de ``AgentMemoryEngine`` (``_parse_ops``): JSON
   invalido / ops malformadas -> [] sin crashear el worker.
6. Ningun dato de usuario a logs ni a la cola (regla #4): la task recibe solo
   identificadores (``user_id``, ``session_id``, ``turn_seq``) y lee el par de
   turnos cifrados, y la respuesta anterior de Ynara, desde ``conversation_turns`` en
   el worker; al proveedor de IA va solo lo que pide la llamada (reglas #4a y #4b):
   la extraccion y, si propone guardar algo, su control. Solo se loguea el conteo
   de ops aplicadas y errores tecnicos SIN contenido.
7. Idempotencia sin tocar ``app/memory/`` ni el schema sagrado: cada intento es
   todo-o-nada (la marca del turno, las ops y su auditoria van en un SAVEPOINT) y,
   con ``turn_seq``, el turno del usuario queda marcado como consolidado en la
   MISMA transaccion (``_turn_marker.claim_turn``). Una re-entrega del mismo turno
   encuentra la marca y no vuelve a escribir.
8. Reintentos ante fallas transitorias del proveedor (``LlmTransientError``: 429,
   5xx, timeout, breaker abierto, sin credito, respuesta degradada) y ante un intento
   que vence el soft limit (``SoftTimeLimitExceeded``): Celery reprograma la task con backoff
   exponencial y jitter, y la ackea tarde (ver ``_CONSOLIDATION_TASK_OPTIONS``). El
   soft limit puede vencer adentro del motor de memoria (extraccion, op o resumen):
   el motor lo recibe en ``reraise`` (``_WORKER_CONTROL_ERRORS``) para no tragarlo
   con su catch-all. Lo permanente (credencial rechazada, request invalido) no se
   reintenta: el motor lo descarta con un log sin contenido.
"""

from __future__ import annotations

import asyncio
import logging
from contextlib import AsyncExitStack
from datetime import UTC, datetime
from uuid import UUID

import redis.asyncio as aioredis
from celery.exceptions import SoftTimeLimitExceeded
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings, get_settings
from app.core.constants import MODEL_ALIAS_AGENT
from app.enums import Mode
from app.llm.clients.base import LLMClient
from app.llm.clients.embedding import EmbeddingClient
from app.llm.clients.factory import build_embedder, build_llm_client, build_reranker
from app.llm.clients.provider_calls import ProviderCallRecorder, RedisProviderCallRecorder
from app.llm.clients.reranker import Reranker
from app.llm.config import load_llm_config
from app.llm.errors import LlmNoCreditError, LlmTransientError
from app.llm.memory_engine import AgentMemoryEngine, apply_ops
from app.llm.usage import MeteredClient, UsageTally
from app.memory.audit import AuditStore
from app.memory.config import MemoryConfigError, RetentionConfig, load_retention_config
from app.memory.episodic import EpisodicMemoryStore  # noqa: F401 -- target de patch en tests
from app.memory.procedural import ProceduralMemoryStore
from app.memory.semantic import SemanticMemoryStore
from app.services.preferences import paused_users
from app.services.usage import usage_day
from app.workers.celery_app import celery_app
from app.workflows._consolidation_helpers import (
    _CONSOLIDATION_TASK_OPTIONS,
    _WORKER_CONTROL_ERRORS,
    _aclose_quietly,  # noqa: F401 -- re-export para tests
    _build_transcript,  # noqa: F401 -- re-export para tests
    _consolidate_session_in_db,
    _episode_exists,  # noqa: F401 -- re-export para tests
    _owned,
    _parse_enqueued_at,
    _parse_origin_mode,
    _parse_source_session_id,
    _retry_or_give_up,
)
from app.workflows._engine import record_usage_apart, worker_session
from app.workflows._turn_marker import TurnClaim, claim_turn, load_previous_reply, load_turn_pair
from app.workflows._wipe_guard import was_wiped_after

logger = logging.getLogger(__name__)


# ---------------------------------------------------------------------------
# Helpers de construccion de deps (inyectables en tests)
# ---------------------------------------------------------------------------


def _build_embedder(settings: Settings) -> EmbeddingClient:
    """Construye el cliente de embeddings para la consolidacion (ADR-028 D4)."""
    return build_embedder(settings)


def _build_call_recorder(settings: Settings) -> ProviderCallRecorder | None:
    """Registro del ultimo resultado de cada proveedor, o ``None`` con el LLM fake.

    Con su propia conexion a Redis: cada intento corre en un event loop nuevo. La cierra el
    ``aclose`` del cliente LLM.
    """
    if settings.llm_backend != "api":
        return None
    return RedisProviderCallRecorder(aioredis.from_url(settings.redis_url), owns_redis=True)


def _build_consolidation_llm(settings: Settings) -> LLMClient:
    """Construye el cliente LLM para consolidacion (alias ``agente``, ``degrade=False``)."""
    return build_llm_client(
        settings, load_llm_config(), degrade=False, recorder=_build_call_recorder(settings)
    )


def _build_reranker() -> Reranker:
    """Construye el reranker passthrough para la consolidacion (ADR-028 D5)."""
    return build_reranker()


def _load_retention_config_safe() -> RetentionConfig:
    """Carga la retention de ``ynara.config.json[memory]``, default-safe ante fallo."""
    try:
        return load_retention_config()
    except MemoryConfigError:
        logger.warning(
            "consolidation: ynara.config.json[memory] de retention invalido, "
            "usando defaults ADR-007 D2 (default=365, sensible=180)"
        )
        return RetentionConfig()


# ---------------------------------------------------------------------------
# Cuerpo async de la consolidacion (separado para inyeccion en tests)
# ---------------------------------------------------------------------------


async def _consolidate_turn_in_db(
    *,
    session: AsyncSession,
    user_id: UUID,
    source_session_id: UUID,
    turn_seq: int,
    mode: str,
    origin_mode: Mode | None,
    llm_client: LLMClient,
    embedder: EmbeddingClient,
    reranker: Reranker,
    enqueued_at: datetime | None = None,
) -> int:
    """Consolida UN turno sobre una ``session`` ya abierta (atomico en SAVEPOINT).

    Lee y descifra el par ``(turn_seq, turn_seq + 1)`` desde ``conversation_turns``.
    Retorna la cantidad de ops aplicadas (0 si el turno no existe, ya estaba
    consolidado o hubo wipe total posterior a ``enqueued_at``). NO commitea.
    """
    if enqueued_at is not None and await was_wiped_after(
        session, user_id=user_id, since=enqueued_at
    ):
        logger.info(
            "consolidate_turn: memoria borrada despues del turno session=%s, no-op",
            source_session_id,
        )
        return 0
    pair = await load_turn_pair(
        session, user_id=user_id, session_id=source_session_id, seq=turn_seq
    )
    if pair is None:
        logger.info(
            "consolidate_turn: turno no encontrado session=%s seq=%d, no-op",
            source_session_id,
            turn_seq,
        )
        return 0
    user_msg, model_response = pair
    # Un «dale» se entiende por lo que Ynara habia ofrecido justo antes.
    previous_response = await load_previous_reply(
        session, user_id=user_id, session_id=source_session_id, seq=turn_seq
    )
    usage = UsageTally()
    mem_engine = AgentMemoryEngine(
        MeteredClient(llm_client, usage), model=MODEL_ALIAS_AGENT, reraise=_WORKER_CONTROL_ERRORS
    )
    # Una falla transitoria del LLM (LlmTransientError) o el soft limit salen de aca,
    # antes de tocar la DB.
    try:
        extraction = await mem_engine.consolidate(
            user_msg=user_msg,
            model_response=model_response,
            mode=mode,
            previous_response=previous_response,
        )
    finally:
        # Suma al uso del día del usuario (y a su tope) aunque después falle el control o el
        # turno resulte ya consolidado: las llamadas que respondieron se pagaron igual. El
        # reintento arranca con otro ``usage``, así que no se cuentan dos veces.
        await record_usage_apart(
            session, user_id=user_id, tally=usage, day=usage_day(datetime.now(UTC))
        )
    async with session.begin_nested():
        if enqueued_at is not None and await was_wiped_after(
            session, user_id=user_id, since=enqueued_at
        ):
            logger.info(
                "consolidate_turn: memoria borrada durante la extraccion session=%s, no-op",
                source_session_id,
            )
            return 0
        claim = await claim_turn(
            session, user_id=user_id, session_id=source_session_id, seq=turn_seq
        )
        if claim is TurnClaim.ALREADY_CONSOLIDATED:
            logger.info(
                "consolidate_turn: turno ya consolidado session=%s seq=%d, no-op",
                source_session_id,
                turn_seq,
            )
            return 0
        if claim is TurnClaim.MISSING:
            logger.info(
                "consolidate_turn: turno sin fila session=%s seq=%d, se consolida sin marca",
                source_session_id,
                turn_seq,
            )
        return await apply_ops(
            extraction.ops,
            session=session,
            semantic_store=SemanticMemoryStore(session, user_id, embedder, reranker),
            procedural_store=ProceduralMemoryStore(session, user_id),
            source_session_id=source_session_id,
            audit_store=AuditStore(session, user_id),
            # El modelo real que extrajo las ops (ADR-028); el enum origin_model queda NULL.
            origin_model_id=extraction.model_id,
            origin_mode=origin_mode,
            reraise=_WORKER_CONTROL_ERRORS,
        )


async def _async_consolidate(
    *,
    user_id: str,
    session_id: str,  # str(ChatSession.id): se parsea a UUID y se usa como FK
    turn_seq: int,
    mode: str,
    # timestamp ISO-8601 UTC del enqueue (guarda contra wipe durante reintento)
    enqueued_at: str | None = None,
    # Inyectables para tests (None => construir desde get_settings())
    settings: Settings | None = None,
    llm_client: LLMClient | None = None,
    embedder: EmbeddingClient | None = None,
    reranker: Reranker | None = None,
    # session inyectable para tests de integracion (evita crear engine nuevo)
    session: AsyncSession | None = None,
) -> int:
    """Nucleo async de la consolidacion; retorna la cantidad de ops aplicadas.

    Si ``session`` se inyecta (tests de integracion), se usa directamente y
    NO se crea engine ni se hace commit (el fixture del test controla el
    ciclo de vida de la sesion). Si es ``None`` (worker Celery en prod), se
    construye el engine con ``NullPool`` (decision #4 M8), se abre la sesion,
    se commitea y se dispone el engine.

    ``session_id`` y ``turn_seq`` identifican el par de turnos cifrados en
    ``conversation_turns``. Si ``session_id`` no es un UUID valido, retorna 0
    sin construir clientes ni consultar la DB (igual que ``_async_consolidate_session``).
    """
    cfg = settings or get_settings()

    uid = UUID(user_id)
    source_session_id = _parse_source_session_id(session_id)
    if source_session_id is None:
        return 0
    # Parse defensivo del mode -> origin_mode de audit_log (nullable, best-effort).
    origin_mode = _parse_origin_mode(mode)
    parsed_enqueued_at = _parse_enqueued_at(enqueued_at)

    # --- Dependencias inyectadas o construidas ---
    # Las que arma la task se cierran al salir del bloque, ande o no el intento; las
    # inyectadas son del caller y no se tocan.
    async with AsyncExitStack() as owned:
        effective_llm = llm_client or _owned(owned, _build_consolidation_llm(cfg))
        effective_embedder = embedder or _owned(owned, _build_embedder(cfg))
        effective_reranker = reranker or _owned(owned, _build_reranker())

        async def _run(db_session: AsyncSession) -> int:
            return await _consolidate_turn_in_db(
                session=db_session,
                user_id=uid,
                source_session_id=source_session_id,
                turn_seq=turn_seq,
                mode=mode,
                origin_mode=origin_mode,
                llm_client=effective_llm,
                embedder=effective_embedder,
                reranker=effective_reranker,
                enqueued_at=parsed_enqueued_at,
            )

        if session is not None:
            # Modo test: usar la sesion inyectada, no crear engine ni commitear
            # (el fixture controla el rollback).
            return await _run(session)

        # Modo produccion: engine NullPool efimero; worker_session commitea al salir
        # del bloque y dispone el engine (decision #4 centralizada en _engine.py).
        async with worker_session(cfg) as db_session:
            return await _run(db_session)


# ---------------------------------------------------------------------------
# Task Celery — firma 100% JSON-serializable (politica en _consolidation_helpers)
# ---------------------------------------------------------------------------


@celery_app.task(bind=True, name="workflows.consolidate_turn", **_CONSOLIDATION_TASK_OPTIONS)
def consolidate_turn(
    self,  # bind=True: self.request.retries dice si quedan reintentos
    *,
    user_id: str,
    session_id: str,
    turn_seq: int,
    mode: str,
    enqueued_at: str | None = None,
) -> None:
    """Task Celery: consolida el turno del usuario en memoria semantica + procedural.

    Recibe solo identificadores (``user_id``, ``session_id``, ``turn_seq``) y lee
    el contenido cifrado desde ``conversation_turns`` en el worker. Firma 100%
    primitivos JSON. Una falla transitoria del proveedor o un intento que vence el
    soft limit se re-levanta para que Celery reintente; cualquier otro fallo se
    loguea sin contenido de usuario (regla #4) y no tumba el worker.
    """
    try:
        applied = asyncio.run(
            _async_consolidate(
                user_id=user_id,
                session_id=session_id,
                turn_seq=turn_seq,
                mode=mode,
                enqueued_at=enqueued_at,
            )
        )
        logger.info(
            "consolidate_turn: user=%s session=%s applied=%d",
            user_id,
            session_id,
            applied,
        )
    except (LlmTransientError, SoftTimeLimitExceeded) as exc:
        _retry_or_give_up(
            self, exc, label="consolidate_turn", user_id=user_id, session_id=session_id
        )
    except Exception as exc:
        # Regla: el worker NUNCA muere por un fallo de consolidacion.
        # regla #4: logger.error (NO logger.exception): el traceback / str(exc) podria
        # arrastrar contenido de usuario a los logs. Se loguea solo el TIPO de excepcion.
        logger.error(
            "consolidate_turn: fallo al consolidar user=%s session=%s: %s (sin datos de usuario)",
            user_id,
            session_id,
            type(exc).__name__,
        )


# ===========================================================================
# Consolidacion EPISODICA (issue #209) — nucleo en _consolidation_helpers
# ===========================================================================


async def _session_consolidation_paused(session: AsyncSession, user_id: UUID) -> bool:
    """``True`` si la persona tiene la memoria en pausa o si no se pudo leer (fail-closed).

    Se loguea solo el tipo del error (regla #4).
    """
    try:
        return user_id in await paused_users(session, [user_id])
    except Exception as exc:
        logger.warning("consolidate_session: no se pudo leer la pausa: %s", type(exc).__name__)
        return True


async def _async_consolidate_session(
    *,
    user_id: str,
    session_id: str,  # str(ChatSession.id): se parsea a UUID (FK episodic.session_id)
    mode: str,
    enqueued_at: str | None = None,
    # Inyectables para tests (None => construir desde get_settings())
    settings: Settings | None = None,
    llm_client: LLMClient | None = None,
    embedder: EmbeddingClient | None = None,
    reranker: Reranker | None = None,
    retention_config: RetentionConfig | None = None,
    session: AsyncSession | None = None,
) -> int:
    """Nucleo async de la consolidacion episodica; retorna 1 si creo un episodio, 0 si no."""
    cfg = settings or get_settings()

    uid = UUID(user_id)
    source_session_id = _parse_source_session_id(session_id)
    if source_session_id is None:
        return 0
    origin_mode = _parse_origin_mode(mode)
    parsed_enqueued_at = _parse_enqueued_at(enqueued_at)
    effective_retention = retention_config or _load_retention_config_safe()

    # Los clientes que arma la task se cierran al salir del bloque, ande o no el
    # intento; los inyectados son del caller y no se tocan.
    async with AsyncExitStack() as owned:
        effective_llm = llm_client or _owned(owned, _build_consolidation_llm(cfg))
        effective_embedder = embedder or _owned(owned, _build_embedder(cfg))
        effective_reranker = reranker or _owned(owned, _build_reranker())

        async def _run(db_session: AsyncSession) -> int:
            # Defensa (B9): la pausa pudo prenderse entre el cierre y la ejecución. Con la
            # memoria en pausa, o si no se puede leer, no se consolida.
            if await _session_consolidation_paused(db_session, uid):
                logger.info(
                    "consolidate_session skipped: memoria en pausa user=%s session=%s",
                    uid,
                    source_session_id,
                )
                return 0
            return await _consolidate_session_in_db(
                session=db_session,
                user_id=uid,
                source_session_id=source_session_id,
                mode=mode,
                origin_mode=origin_mode,
                llm_client=effective_llm,
                embedder=effective_embedder,
                reranker=effective_reranker,
                retention_config=effective_retention,
                enqueued_at=parsed_enqueued_at,
            )

        if session is not None:
            # Modo test: usar la sesion inyectada, no crear engine ni commitear.
            return await _run(session)

        # Modo produccion: engine NullPool efimero; worker_session commitea al salir
        # del bloque y dispone el engine (decision #4 centralizada en _engine.py).
        async with worker_session(cfg) as db_session:
            return await _run(db_session)


@celery_app.task(bind=True, name="workflows.consolidate_session", **_CONSOLIDATION_TASK_OPTIONS)
def consolidate_session(
    self,  # bind=True: self.request.retries dice si quedan reintentos
    *,
    user_id: str,
    session_id: str,
    mode: str = Mode.VIDA.value,
    enqueued_at: str | None = None,
) -> None:
    """Task Celery: al cerrar la sesion, resume sus turnos en ``episodic_memory``.

    Firma 100% strings/primitivos (``task_serializer='json'``). NUNCA cruza el
    wire un ``AsyncSession``, un ``LLMClient``, un ``UUID`` ni un store.

    El cuerpo async se corre con ``asyncio.run`` (worker prefork de Celery). Una falla
    transitoria del proveedor, o un intento que vence el soft limit, se re-levanta para
    que Celery reintente (mismos ``_CONSOLIDATION_TASK_OPTIONS`` que
    ``consolidate_turn``: el resumen y la purga van en un solo commit y un episodio
    existente corta, asi que re-ejecutar no duplica); cualquier otro fallo, o la falla
    transitoria con los reintentos agotados, se loguea SIN el contenido del usuario
    (regla #4) y NO tumba el worker.

    Args:
        user_id: UUID del usuario como string (JSON-safe).
        session_id: ``str(ChatSession.id)`` (FK a ``sessions.id`` / a
            ``episodic_memory.session_id``). El enqueue post-commit (desde
            ``close_session``) garantiza que la ``ChatSession`` ya este persistida.
        mode: Modo de la sesion (p.ej. 'bienestar' -> ``is_sensitive=True``).
            Default ``vida`` para tolerar un payload viejo sin ``mode``.
    """
    try:
        created = asyncio.run(
            _async_consolidate_session(
                user_id=user_id,
                session_id=session_id,
                mode=mode,
                enqueued_at=enqueued_at,
            )
        )
        logger.info(
            "consolidate_session: user=%s session=%s created=%d",
            user_id,
            session_id,
            created,
        )
    except (LlmTransientError, LlmNoCreditError, SoftTimeLimitExceeded) as exc:
        # ``LlmNoCreditError``: el embedding del resumen, que no pasa por ``apply_ops``.
        _retry_or_give_up(
            self, exc, label="consolidate_session", user_id=user_id, session_id=session_id
        )
    except Exception as exc:
        # Regla: el worker NUNCA muere por un fallo de consolidacion episodica.
        # regla #4: logger.error (NO logger.exception): el traceback / str(exc) podria
        # arrastrar contenido de usuario a los logs. Se loguea solo el TIPO de excepcion.
        logger.error(
            "consolidate_session: fallo user=%s session=%s: %s (sin datos de usuario)",
            user_id,
            session_id,
            type(exc).__name__,
        )
