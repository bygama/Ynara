"""Seed de memoria desde el intake del onboarding (G4, ADR-026 §2).

Convierte las señales **memory-bound** del onboarding en memoria del moat. El
endpoint operativo (``POST /v1/onboarding``) persiste lo operativo (display_name +
preferences) y, en la MISMA transacción, llama acá para sembrar:

- ``mood`` + ``mood_free_text`` -> **1 hecho semántico** ("ánimo inicial").
- ``about`` (estudia / trabaja / propósito / intereses) -> **un hecho semántico por
  campo no vacío** (criterio "un hecho por op" del extractor de memoria).
- ``about.dedication`` -> **1 entrada procedural** (preferencia estructurada).

Routing fijado por ADR-026 §2: lo operativo va a ``users`` (NO acá); a memoria solo
"quién es el usuario". Modos y a11y NUNCA entran a memoria (ensucian el recall).

SAGRADO (regla #3): escribe en ``semantic_memory`` / ``procedural_memory`` /
``audit_log``. Este módulo NO edita las tablas ni los stores sagrados — **reusa las
primitivas existentes** (``SemanticMemoryStore.add`` / ``ProceduralMemoryStore.upsert``
/ ``AuditStore.record``), así que no hay migración del schema sagrado (ADR-026).

REGLA #4: el contenido del usuario viaja al store, que lo **cifra** (semantic) antes
de persistir; ``audit_log`` solo guarda el ``record_hash`` (sha256), nunca el texto.
Ningún contenido va a logs.

Idempotencia (ADR-026 §4): re-onboarding NO duplica memoria.
- **semantic** (skip-if-seeded): mientras quede ALGÚN hecho sembrado (una fila del seed en
  ``audit_log``, por ``origin_tool``, cuyo hecho sigue en ``semantic_memory``),
  re-onboardear NO re-siembra (``_has_seeded_semantic``). Si la persona los borró todos,
  sí. Antes el dedupe era por hash
  del ``content``, pero el free-text editado (hash distinto) se colaba y agregaba un
  hecho nuevo dejando el viejo; el gate coarse lo evita. La memoria semántica queda
  congelada en la del 1er onboarding y NO se tocan filas sagradas existentes.
  Los hechos se guardan todos o ninguno: si uno falla (embedder caído) no queda marca de
  audit, y un re-onboarding posterior los siembra enteros.
- **procedural**: ``upsert`` por ``key`` (ON CONFLICT) -> una sola fila; el dedupe por
  hash evita re-registrar un audit idéntico. Re-onboardear refleja el último valor. Si la
  persona borró la dedicación, la misma se vuelve a guardar.

Memoria en pausa: no se siembra nada, ni hechos ni dedicación. Como no queda marca de
audit, un envío posterior, ya sin la pausa, siembra normalmente.

Borrado total: las marcas anteriores al último wipe no cuentan. Lo que decían ya no está, así
que un envío posterior vuelve a sembrar.

Atomicidad: corre dentro de la transacción del endpoint (un solo ``commit`` al
final). Los hechos con sus filas de audit van en un ``begin_nested()`` (SAVEPOINT) y la
dedicación con la suya en otro: un fallo del embedder NO envenena la transacción ni tumba
el onboarding operativo (best-effort).
"""

from __future__ import annotations

import logging
from dataclasses import dataclass
from datetime import datetime
from uuid import UUID

from sqlalchemy import ColumnElement, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.enums import AuditOperation, MemoryLayer
from app.llm.clients.embedding import EmbeddingClient
from app.llm.clients.reranker import Reranker
from app.memory.audit import AuditStore
from app.memory.hashing import compute_record_hash, procedural_hash_payload
from app.memory.procedural import ProceduralMemoryStore
from app.memory.semantic import SemanticMemoryStore
from app.models.audit import AuditLog
from app.models.memory import ProceduralMemory, SemanticMemory
from app.schemas.memory import ProceduralMemoryUpsert, SemanticMemoryCreate
from app.schemas.onboarding import AboutYou, FactsSkipped, OnboardingIntake

logger = logging.getLogger(__name__)

# Marcador de origen NUEVO para ``audit_log`` (ADR-026 §2): distingue el seed del
# onboarding de la consolidación (con el id del modelo en ``origin_model_id``) y de los
# edits del dueño por HTTP (``origin_*`` todos ``None``). ``origin_tool`` es
# ``String(80)`` libre -> sin enum ni migración. También es la llave del
# skip-if-seeded semántico (``_has_seeded_semantic``) y del dedupe procedural
# (``_already_seeded``).
ONBOARDING_AUDIT_ORIGIN = "onboarding"

# Key procedural de la dedicación. Idempotente por key (``upsert`` ON CONFLICT).
# Namespaced para dejar la provenance clara y no colisionar con keys que el agente pudiera
# inventar en la consolidación.
DEDICATION_KEY = "onboarding.dedication"


@dataclass(frozen=True)
class SeedResult:
    """Qué pasó con lo que traía el intake: hechos y dedicación, sin contenido.

    Una dedicación igual a la guardada no cuenta en ninguno.
    """

    saved: int = 0
    failed: int = 0
    skipped: FactsSkipped | None = None


def _mood_fact(mood: list[str], mood_free_text: str | None) -> str | None:
    """Un (1) hecho semántico free-text del ánimo inicial, o ``None`` si no hay señal.

    Los hechos van en segunda persona con voseo: Memoria los muestra como una cita que
    Ynara le dice a la persona (igual que la consolidación).
    """
    moods = [m.strip() for m in mood if m.strip()]
    free = (mood_free_text or "").strip()
    if not moods and not free:
        return None
    if moods:
        fact = f"El primer día te sentías: {', '.join(moods)}."
    else:
        fact = "El primer día me contaste cómo te sentías."
    if free:
        fact += f" En tus palabras: “{free}”."
    return fact


def _about_facts(about: AboutYou | None) -> list[str]:
    """Hechos semánticos de "sobre vos": uno por campo no vacío (0..4)."""
    if about is None:
        return []
    facts: list[str] = []
    if about.study_what.strip():
        facts.append(f"Estudiás {about.study_what.strip()}.")
    if about.work_what.strip():
        facts.append(f"Trabajás en {about.work_what.strip()}.")
    if about.purpose.strip():
        # Citado: la persona lo escribe en primera persona («organizarme»).
        facts.append(f"Me contaste para qué querés usarme: “{about.purpose.strip()}”.")
    if about.interests.strip():
        facts.append(f"Te interesan: {about.interests.strip()}.")
    return facts


def _semantic_facts(intake: OnboardingIntake) -> list[str]:
    """Todos los hechos semánticos a sembrar: ánimo inicial (0..1) + sobre vos (0..4)."""
    facts: list[str] = []
    mood = _mood_fact(intake.mood, intake.mood_free_text)
    if mood is not None:
        facts.append(mood)
    facts.extend(_about_facts(intake.about))
    return facts


def _seed_marks(
    user_id: UUID, layer: MemoryLayer, wiped_at: datetime | None
) -> list[ColumnElement[bool]]:
    """Las filas de audit del seed en ``layer`` que siguen valiendo: posteriores al último wipe."""
    marks = [
        AuditLog.user_id == user_id,
        AuditLog.target_layer == layer,
        AuditLog.origin_tool == ONBOARDING_AUDIT_ORIGIN,
    ]
    if wiped_at is not None:
        marks.append(AuditLog.created_at > wiped_at)
    return marks


async def _already_seeded(
    session: AsyncSession, user_id: UUID, record_hash: str, wiped_at: datetime | None
) -> bool:
    """¿El seed ya guardó esta dedicación, y la fila sigue ahí? (dedupe por ``record_hash``).

    El seed no tiene columna de hash en las tablas sagradas (semantic va cifrado), pero
    el ``record_hash`` (sha256 del contenido) YA vive en ``audit_log``. Filtra por el
    marcador del seed (``origin_tool``) para no chocar con hashes de la consolidación. Si la
    persona después la editó, la fila es la misma y no se pisa; si la borró, la marca no cuenta.
    REGLA #4: no descifra nada — solo compara digests.
    """
    stmt = (
        select(AuditLog.id)
        .join(
            ProceduralMemory,
            (ProceduralMemory.id == AuditLog.target_id)
            & (ProceduralMemory.user_id == AuditLog.user_id),
        )
        .where(
            *_seed_marks(user_id, MemoryLayer.PROCEDURAL, wiped_at),
            AuditLog.record_hash == record_hash,
        )
        .limit(1)
    )
    return (await session.execute(stmt)).first() is not None


async def _has_seeded_semantic(
    session: AsyncSession, user_id: UUID, wiped_at: datetime | None
) -> bool:
    """¿Queda ALGÚN hecho semántico sembrado por el onboarding? (skip-if-seeded).

    Idempotencia semántica (ADR-026 §4): mira si existe CUALQUIER fila de audit del seed
    (``origin_tool``) cuyo hecho sigue guardado; si la hay, re-onboardear NO re-siembra
    (evita duplicar cuando el free-text cambió, que el dedupe por hash no cazaba). La marca
    de un hecho que la persona borró a mano no cuenta. REGLA #4: solo consulta ids, no
    descifra contenido. Si el 1er seed falló (embedder caído), no hay marca y un
    re-onboarding posterior sí siembra.
    """
    stmt = (
        select(AuditLog.id)
        .join(
            SemanticMemory,
            (SemanticMemory.id == AuditLog.target_id)
            & (SemanticMemory.user_id == AuditLog.user_id),
        )
        .where(*_seed_marks(user_id, MemoryLayer.SEMANTIC, wiped_at))
        .limit(1)
    )
    return (await session.execute(stmt)).first() is not None


async def _seed_semantic(
    session: AsyncSession,
    semantic_store: SemanticMemoryStore,
    audit_store: AuditStore,
    facts: list[str],
) -> bool:
    """Inserta los hechos semánticos + sus filas de audit en un SAVEPOINT: todos o ninguno.

    Guardar una parte dejaría la marca que saltea el próximo envío, y el resto se perdería.
    Best-effort: si embed/insert/audit falla, el savepoint revierte y se loguea SIN
    contenido (regla #4); el onboarding no se cae. Devuelve ``True`` si sembró.
    """
    try:
        async with session.begin_nested():
            for content in facts:
                out = await semantic_store.add(
                    SemanticMemoryCreate(content=content, source_session_id=None)
                )
                await audit_store.record(
                    operation=AuditOperation.WRITE,
                    target_layer=MemoryLayer.SEMANTIC,
                    target_id=out.id,
                    record_hash=compute_record_hash(content),
                    origin_tool=ONBOARDING_AUDIT_ORIGIN,
                    sensitive=False,
                )
        return True
    except Exception:
        logger.warning("onboarding_seed: hechos semánticos revertidos (savepoint), skip")
        return False


async def _seed_dedication(
    session: AsyncSession,
    procedural_store: ProceduralMemoryStore,
    audit_store: AuditStore,
    value: dict[str, str],
    record_hash: str,
) -> bool:
    """Upsert de la dedicación (procedural) + su fila de audit en un SAVEPOINT.

    Idempotente por key (ON CONFLICT). Best-effort igual que ``_seed_semantic``.
    """
    try:
        async with session.begin_nested():
            out = await procedural_store.upsert(
                ProceduralMemoryUpsert(key=DEDICATION_KEY, value=value)
            )
            await audit_store.record(
                operation=AuditOperation.WRITE,
                target_layer=MemoryLayer.PROCEDURAL,
                target_id=out.id,
                record_hash=record_hash,
                origin_tool=ONBOARDING_AUDIT_ORIGIN,
                sensitive=False,
            )
        return True
    except Exception:
        logger.warning("onboarding_seed: dedicación procedural revertida (savepoint), skip")
        return False


async def seed_onboarding_memory(
    *,
    session: AsyncSession,
    user_id: UUID,
    intake: OnboardingIntake,
    embedder: EmbeddingClient,
    reranker: Reranker,
    paused: bool,
) -> SeedResult:
    """Siembra memoria semántica + procedural desde el intake (best-effort, sagrado).

    Corre dentro de la transacción del endpoint (que commitea al final). Construye los
    stores ligados al ``user_id`` (aislamiento estructural), arma los hechos y la
    preferencia de dedicación, deduplica contra ``audit_log`` y aplica los hechos en un
    SAVEPOINT y la dedicación en otro. NUNCA propaga: si uno falla, el otro sigue.

    Con la memoria en pausa (``paused``) no escribe nada. Devuelve ``SeedResult``, para que
    la respuesta no dé por guardado lo que falló.
    """
    if paused:
        return SeedResult(skipped="paused")

    # Import acá: ``app.workflows`` importa a Hoy, que importa este módulo.
    from app.workflows._wipe_guard import last_wipe_at

    # Flush de lo operativo (pendiente en la sesión) ANTES de abrir savepoints: un
    # rollback de savepoint no debe revertir el write operativo del endpoint.
    await session.flush()

    semantic_store = SemanticMemoryStore(session, user_id, embedder, reranker)
    procedural_store = ProceduralMemoryStore(session, user_id)
    audit_store = AuditStore(session, user_id)

    # Idempotencia semántica (skip-if-seeded): si queda algún hecho semántico del
    # onboarding, re-onboardear NO re-siembra
    # —evita duplicar cuando el free-text cambió (el dedupe por hash no lo cazaba)— y no
    # toca las filas sagradas existentes. Si el 1er seed falló (embedder caído -> sin marca
    # de audit) o la persona borró todos esos hechos, un re-onboarding posterior sí siembra.
    wiped_at = await last_wipe_at(session, user_id)
    results: list[bool] = []
    skipped: FactsSkipped | None = None
    facts = _semantic_facts(intake)
    if facts and await _has_seeded_semantic(session, user_id, wiped_at):
        skipped = "already_saved"
    elif facts:
        seeded = await _seed_semantic(session, semantic_store, audit_store, facts)
        results += [seeded] * len(facts)

    dedication = intake.about.dedication if intake.about else None
    if dedication is not None:
        value: dict[str, str] = {"dedication": dedication}
        record_hash = compute_record_hash(procedural_hash_payload(DEDICATION_KEY, value))
        if not await _already_seeded(session, user_id, record_hash, wiped_at):
            results.append(
                await _seed_dedication(session, procedural_store, audit_store, value, record_hash)
            )

    return SeedResult(saved=results.count(True), failed=results.count(False), skipped=skipped)
