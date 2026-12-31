"""Cliente resiliente: retry + circuit breaker + respaldo (M3, ADR-028).

``ResilientClient`` implementa ``LLMClient`` (drop-in para el router) y envuelve un
``ClientPool``. Politica de errores, esperas y breaker vive en ``_resilience.py``; aca
queda el recorrido de los candidatos, el streaming y el presupuesto global.
"""

from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import AsyncIterator, Awaitable, Callable, Sequence

from app.llm.clients._resilience import (
    BREAKER_ERRORS,
    DEFAULT_MAX_WAIT_WITH_FALLBACK_S,
    DEFAULT_REQUEST_MARGIN_S,
    REQUEST_ERRORS,
    BreakerTally,
    ChainOutcome,
    RetryPolicy,
    aggregate_health,
    client_label,
    own_model_id,
    probe_all_health,
)
from app.llm.clients.base import LLMClient
from app.llm.clients.circuit import CircuitBreaker
from app.llm.clients.pool import ClientPool
from app.llm.clients.provider_calls import NullProviderCallRecorder, ProviderCallRecorder
from app.llm.errors import (
    LlmError,
    LlmTimeoutError,
    LlmTransientError,
    ModelNotServedError,
    degraded_response,
)
from app.llm.schemas import (
    ChatMessage,
    CompletionChunk,
    CompletionResult,
    ModelHealth,
    ToolChoice,
    ToolSpec,
)
from app.llm.turn_phases import LlmCallPhase, start_llm_call

logger = logging.getLogger(__name__)

_DEFAULT_DEGRADED_TEXT = "Estoy con un problema tecnico, proba en un ratito."

# Presupuesto global (en segundos) para TODA la cadena de candidatos + respaldo
# de un ``complete``. Sin este tope, el peor caso es ~timeout_per_request x
# max_attempts x N_candidatos (p.ej. 20s x 3 x 2 -> 2 min) antes de degradar.
# Al vencerse el budget se corta limpio y se devuelve la respuesta degradada
# (mismo contrato que agotar la cadena), dando ademas un punto de cancelacion
# async cooperativo. Es una cota defensiva, no el camino feliz.
#
# Relacion con el timeout POR request (``PROVIDER_REQUEST_TIMEOUT_S`` de la
# factory, 20s): para que un proveedor colgado deje lugar al respaldo, su timeout
# por request tiene que entrar varias veces en este tope (intentos x timeout +
# backoff + el request al respaldo); si no, el presupuesto corta antes y la
# respuesta degrada. ``check_resilience_budget`` lo verifica al armar el cliente.
_DEFAULT_TOTAL_BUDGET_S: float = 90.0


class ResilientClient:
    """Envuelve un ``ClientPool`` con retry, breaker y respaldo."""

    def __init__(
        self,
        pool: ClientPool,
        *,
        max_attempts: int = 3,
        base_backoff_s: float = 0.5,
        max_backoff_s: float = 8.0,
        total_budget_s: float = _DEFAULT_TOTAL_BUDGET_S,
        rate_limit_max_wait_with_fallback_s: float = DEFAULT_MAX_WAIT_WITH_FALLBACK_S,
        rate_limit_request_margin_s: float = DEFAULT_REQUEST_MARGIN_S,
        degraded_text: str = _DEFAULT_DEGRADED_TEXT,
        degrade: bool = True,
        clock: Callable[[], float] = time.monotonic,
        sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
        breaker_factory: Callable[[], CircuitBreaker] = CircuitBreaker,
        recorder: ProviderCallRecorder | None = None,
    ) -> None:
        """Configura la politica de resiliencia.

        ``total_budget_s`` es el deadline global de ``complete``: envuelve toda
        la cadena de candidatos + respaldo para que la respuesta degradada
        llegue rapido en vez de sumar el timeout de cada intento. El corte lo
        hace el reloj del event loop (``asyncio.timeout``); ``clock`` mide
        cuanto queda de ese presupuesto para decidir si se respeta el
        ``Retry-After`` de un 429. ``clock`` y ``sleep`` son inyectables para
        tests deterministas; el ``breaker_factory`` construye un
        ``CircuitBreaker`` por cada cliente del pool, que comparten los alias base,
        y otro por cada clave opcional con modelo propio (ADR-044; ver
        ``_breaker``).

        Ante un 429, ``rate_limit_max_wait_with_fallback_s`` es el
        ``Retry-After`` mas largo que se espera si hay un respaldo disponible, y
        ``rate_limit_request_margin_s`` lo que tiene que quedar del presupuesto
        despues de esperar, para el request (ver ``RetryPolicy``).

        ``degrade`` decide que pasa cuando la cadena se agota sin resultado. ``True``
        (el default: el chat y el playground) devuelve ``degraded_response()``.
        ``False`` levanta el error, para quien puede reintentar mas tarde (la
        consolidacion de memoria en el worker): una respuesta degradada no distingue un
        429 de una credencial rechazada, y solo el primero vale la pena reintentar.

        ``recorder`` recibe como termino cada llamada a un proveedor, para el panel admin
        (ver ``provider_calls``). Los errores del request no se le avisan: no dicen nada
        del proveedor.
        """
        self._policy = RetryPolicy(
            max_attempts=max_attempts,
            base_backoff_s=base_backoff_s,
            max_backoff_s=max_backoff_s,
            max_wait_with_fallback_s=rate_limit_max_wait_with_fallback_s,
            request_margin_s=rate_limit_request_margin_s,
        )
        self._pool = pool
        self._total_budget_s = total_budget_s
        self._degraded_text = degraded_text
        self._degrade = degrade
        self._clock = clock
        self._sleep = sleep
        self._recorder = recorder or NullProviderCallRecorder()
        self._breakers: dict[int, CircuitBreaker] = {
            id(client): breaker_factory() for client in pool.clients
        }
        self._breaker_factory = breaker_factory
        self._own_breakers: dict[tuple[int, str], CircuitBreaker] = {}

    def _breaker(self, client: LLMClient, model: str) -> CircuitBreaker:
        """El breaker de ``client`` para ``model``.

        Una clave opcional con un modelo que no usan los alias base (ADR-044) tiene el suyo:
        si se cae, no corta a los demas del mismo proveedor. Es por clave y no por modelo
        para que las respuestas cortas del clasificador no tapen las caidas de un modo con
        el mismo modelo. Los alias base comparten el del cliente.
        """
        if own_model_id(client, model) is None:
            return self._breakers[id(client)]
        key = (id(client), model)
        if key not in self._own_breakers:
            self._own_breakers[key] = self._breaker_factory()
        return self._own_breakers[key]

    def serves_model(self, model: str) -> bool:
        """``True`` si algun cliente del pool sirve el modelo."""
        return bool(self._pool.candidates(model))

    async def aclose(self) -> None:
        """Libera los recursos de los clientes del pool (``httpx.AsyncClient``).

        Delega en ``ClientPool.aclose``; lo llama el shutdown del lifespan para
        no filtrar conexiones de los clientes HTTP en produccion. Tambien cierra el
        ``recorder``, que espera sus escrituras en curso.
        """
        try:
            await self._pool.aclose()
        finally:
            await self._recorder.aclose()

    async def health(self) -> ModelHealth:
        """Salud agregada: sano si al menos un cliente del pool responde."""
        return await aggregate_health(self._pool.clients)

    async def provider_health(self) -> list[ModelHealth]:
        """Salud de cada cliente del pool en orden (sondeados en paralelo)."""
        return await probe_all_health(self._pool.clients)

    async def complete(
        self,
        *,
        model: str,
        messages: list[ChatMessage],
        tools: list[ToolSpec] | None = None,
        max_tokens: int = 1024,
        temperature: float = 0.7,
        thinking: bool | None = None,
        tool_choice: ToolChoice = "auto",
        timeout_s: float | None = None,
        budget_s: float | None = None,
        backup_model: str | None = None,
    ) -> CompletionResult:
        """Completa con retry + respaldo; degrada si todo falla.

        Toda la cadena de candidatos vive bajo un deadline global
        (``total_budget_s``): si se vence, se corta y se degrada igual que al
        agotar la cadena, evitando que el peor caso sume el timeout de cada
        intento (P2.5). Si el corte agarra un request en curso, ese candidato
        cuenta como caido en su breaker (no respondio a tiempo); si agarra una
        espera entre intentos, el proveedor ya habia contestado y cuenta como
        exito, salvo que un intento anterior haya sido una caida. En los dos
        casos una prueba HALF_OPEN no queda colgada.

        ``budget_s`` acorta ese deadline para esta llamada (el clasificador espera 3 s).
        El corte cuenta igual en el breaker de un modelo propio (ADR-044 D7), que si no
        nunca se abriria con el modelo colgado. En el que comparten los alias base cuenta
        solo si ``budget_s`` es lo que queda de un turno. Si es el tope de un solo
        request (no pasa de ``timeout_s``), no: tardar mas que un tope corto no es estar
        caido, y abrirlo cortaria el chat.

        ``thinking`` es passthrough puro hacia el cliente subyacente (ADR-012 D4):
        no hay logica nueva, solo se hila por toda la cadena de candidatos.

        ``backup_model`` es el que el caller va a pedir si este falla (ADR-044 D4): cuenta
        como respaldo ante un 429.

        Con ``degrade=False``, en vez de degradar levanta: el rechazo del proveedor si
        TODOS los candidatos del modelo lo rechazaron (``LlmAuthError`` o
        ``LlmProviderRejectedError``: reintentar da lo mismo), ``ModelNotServedError``
        si ninguno sirve el modelo, y ``LlmTransientError`` en cualquier otro caso
        (caidas, 429, sin credito, breaker abierto, presupuesto vencido: mas tarde puede
        andar).
        """
        tally = BreakerTally()
        outcome = ChainOutcome()
        total_s = self._total_budget_s if budget_s is None else min(budget_s, self._total_budget_s)
        deadline = self._clock() + total_s
        call = start_llm_call()
        try:
            async with asyncio.timeout(total_s):
                result = await self._run_candidates(
                    tally,
                    outcome,
                    deadline,
                    call,
                    model=model,
                    messages=messages,
                    tools=tools,
                    max_tokens=max_tokens,
                    temperature=temperature,
                    thinking=thinking,
                    tool_choice=tool_choice,
                    timeout_s=timeout_s,
                    backup_model=backup_model,
                )
        except TimeoutError:
            # Budget global agotado: misma ruta que agotar la cadena.
            short = timeout_s is not None and budget_s is not None and budget_s <= timeout_s
            if short and tally.shared:
                tally.cancel()
            else:
                if tally.in_flight is not None:
                    self._recorder.error(tally.in_flight, LlmTimeoutError("presupuesto agotado"))
                tally.resolve(cut=True)
            if not self._degrade:
                logger.warning("llm: presupuesto agotado, sin respuesta")
                raise LlmTransientError("presupuesto agotado") from None
            logger.warning("llm: presupuesto agotado, respuesta degradada")
            return degraded_response(text=self._degraded_text, model_name=model)
        except BaseException:
            # Cancelacion del caller (CancelledError) u otra BaseException: liberar
            # una prueba HALF_OPEN en vuelo sin marcar exito ni fallo del proveedor.
            tally.cancel()
            raise
        if result is not None:
            return result
        if not self._degrade:
            logger.warning("llm: sin candidatos disponibles, sin respuesta")
            raise outcome.error(model)
        logger.warning("llm: sin candidatos disponibles, respuesta degradada")
        return degraded_response(text=self._degraded_text, model_name=model)

    async def _run_candidates(
        self,
        tally: BreakerTally,
        outcome: ChainOutcome,
        deadline: float,
        call: LlmCallPhase | None,
        *,
        model: str,
        messages: list[ChatMessage],
        tools: list[ToolSpec] | None,
        max_tokens: int,
        temperature: float,
        thinking: bool | None,
        tool_choice: ToolChoice,
        timeout_s: float | None,
        backup_model: str | None,
    ) -> CompletionResult | None:
        """Recorre los candidatos (principal -> respaldo).

        Devuelve el primer resultado exitoso, o ``None`` si todos se agotan /
        tienen el breaker abierto (el caller degrada o levanta). ``outcome`` anota
        como termino cada candidato que no dio resultado.
        """
        candidates = self._pool.candidates(model)
        for index, client in enumerate(candidates):
            breaker = self._breaker(client, model)
            if not breaker.allow():
                outcome.skipped = True
                continue
            result = await self._try_candidate(
                client,
                breaker,
                tally,
                outcome,
                deadline,
                candidates[index + 1 :],
                call,
                model=model,
                messages=messages,
                tools=tools,
                max_tokens=max_tokens,
                temperature=temperature,
                thinking=thinking,
                tool_choice=tool_choice,
                timeout_s=timeout_s,
                backup_model=backup_model,
            )
            if result is not None:
                return result
        return None

    async def _try_candidate(
        self,
        client: LLMClient,
        breaker: CircuitBreaker,
        tally: BreakerTally,
        outcome: ChainOutcome,
        deadline: float,
        fallbacks: Sequence[LLMClient],
        call: LlmCallPhase | None,
        *,
        model: str,
        messages: list[ChatMessage],
        tools: list[ToolSpec] | None,
        max_tokens: int,
        temperature: float,
        thinking: bool | None,
        tool_choice: ToolChoice,
        timeout_s: float | None,
        backup_model: str | None,
    ) -> CompletionResult | None:
        """Reintenta un candidato; ``None`` si se agota (toca el respaldo).

        Re-lanza los errores del request sin probar el siguiente candidato.
        Un rechazo del proveedor (credencial o 4xx propio) o un 429 que no
        conviene esperar cortan los reintentos de este candidato; el resto de
        los ``LlmError`` se reintentan con backoff. ``fallbacks`` son los
        candidatos que siguen: si alguno puede atender, un 429 no se espera
        salvo que sea corto (ver ``RetryPolicy``). El breaker se resuelve
        siempre (ver ``BreakerTally``). Si se agota, anota en ``outcome`` el ultimo
        error del candidato (el modo sin degradar elige con eso que levantar). Cada
        intento suma en ``call`` (la traza del turno) y cada reintento deja un log.
        """
        tally.start(breaker, shared=breaker is self._breakers[id(client)])
        label = client_label(client)
        last_error: LlmError | None = None
        for attempt in range(self._policy.max_attempts):
            tally.sending(label)
            if call is not None:
                call.attempts += 1
            try:
                result = await client.complete(
                    model=model,
                    messages=messages,
                    tools=tools,
                    max_tokens=max_tokens,
                    temperature=temperature,
                    thinking=thinking,
                    tool_choice=tool_choice,
                    timeout_s=timeout_s,
                )
            except REQUEST_ERRORS:
                tally.resolve()
                raise
            except LlmError as exc:
                # Transitorio, rechazo del proveedor (credencial o 4xx propio) o
                # LlmError no clasificado (respuesta sin choices, tool parse error).
                tally.note(exc)
                self._recorder.error(label, exc)
                last_error = exc
                delay = self._policy.delay(
                    exc,
                    attempt,
                    deadline - self._clock(),
                    has_fallback=self._any_available(fallbacks, model)
                    or self._backup_available(backup_model),
                )
                if delay is None:
                    break
                _log_retry(client, exc, attempt, delay)
                await self._sleep(delay)
            else:
                tally.succeed()
                self._recorder.ok(label)
                return result
        tally.resolve()
        if last_error is not None:
            outcome.errors.append(last_error)
        logger.warning(
            "llm: candidato %s descartado (%s)",
            client_label(client),
            type(last_error).__name__,
        )
        return None

    def _any_available(self, clients: Sequence[LLMClient], model: str) -> bool:
        """``True`` si el breaker de alguno de ``clients`` lo dejaria atender ``model``.

        Usa ``would_allow()``: preguntar no consume la prueba HALF_OPEN de un
        respaldo, que queda para cuando le toque.
        """
        return any(self._breaker(client, model).would_allow() for client in clients)

    def _backup_available(self, model: str | None) -> bool:
        """``True`` si el caller tiene otro ``model`` para pedir y alguien puede atenderlo."""
        return model is not None and self._any_available(self._pool.candidates(model), model)

    def stream(
        self,
        *,
        model: str,
        messages: list[ChatMessage],
        tools: list[ToolSpec] | None = None,
        max_tokens: int = 1024,
        temperature: float = 0.7,
        thinking: bool | None = None,
        tool_choice: ToolChoice = "auto",
        timeout_s: float | None = None,
        backup_model: str | None = None,
    ) -> AsyncIterator[CompletionChunk]:
        """Streamea desde el primer candidato que responda.

        Antes del primer chunk recorre los candidatos como ``complete`` (principal ->
        respaldo): reintenta el mismo con la misma ``RetryPolicy`` (backoff, o el
        ``Retry-After`` de un 429 si conviene esperarlo) y, si se agota o el error no se
        reintenta (credencial rechazada, 4xx propio), pasa al siguiente. El presupuesto
        global (``total_budget_s``) solo decide si se espera un ``Retry-After``: no corta
        el stream, que puede durar lo que tarde el modelo en escribir. Si fallan todos,
        propaga el error del ultimo (el caller decide como degradar el streaming). Un
        error del request se propaga sin probar el respaldo, que fallaria igual. Una vez
        emitido el primer chunk no hay respaldo ni retry: un corte a mitad del stream se
        propaga. Si ningun candidato tiene el breaker en condiciones, levanta
        ``LlmTransientError`` sin llamar a ninguno, como ``complete`` degrada sin
        llamar: el caller degrada al instante en vez de esperar el timeout de un
        proveedor caido.

        Cada candidato que se prueba resuelve su breaker UNA vez, con el criterio de
        ``complete`` (``BreakerTally``): exito si dio el stream, aunque un intento
        anterior haya sido una caida; si no, falla si alguno de sus intentos fue una
        caida y exito si el proveedor contesto (un 429, un rechazo). Asi se cierra la
        prueba HALF_OPEN que ``allow()`` pudo haber abierto. ``allow()`` se pide recien
        al llegar a cada candidato, para no consumir la prueba de uno que no se usa.

        ``thinking`` es passthrough puro hacia el cliente elegido (ADR-012 D4).
        """
        return self._stream(
            model=model,
            messages=messages,
            tools=tools,
            max_tokens=max_tokens,
            temperature=temperature,
            thinking=thinking,
            tool_choice=tool_choice,
            timeout_s=timeout_s,
            backup_model=backup_model,
        )

    async def _stream(
        self,
        *,
        model: str,
        messages: list[ChatMessage],
        tools: list[ToolSpec] | None,
        max_tokens: int,
        temperature: float,
        thinking: bool | None,
        tool_choice: ToolChoice,
        timeout_s: float | None,
        backup_model: str | None,
    ) -> AsyncIterator[CompletionChunk]:
        candidates = self._pool.candidates(model)
        if not candidates:
            raise ModelNotServedError(model)
        deadline = self._clock() + self._total_budget_s
        last_error: LlmError | None = None
        call = start_llm_call()
        for index, client in enumerate(candidates):
            breaker = self._breaker(client, model)
            if not breaker.allow():
                continue
            # Una caida (``BREAKER_ERRORS``) en algun intento abre el breaker al
            # resolver, salvo que el candidato termine dando el stream. Un error que no
            # es ``LlmError`` lo abre siempre. Cancelacion / corte del consumidor
            # (``CancelledError`` / ``GeneratorExit``, ambos ``BaseException``) no marcan
            # exito ni fallo, pero liberan una prueba HALF_OPEN con ``cancel_probe()``.
            crashed = False
            emitted = False
            try:
                for attempt in range(self._policy.max_attempts):
                    if call is not None:
                        call.attempts += 1
                    try:
                        async for chunk in client.stream(
                            model=model,
                            messages=messages,
                            tools=tools,
                            max_tokens=max_tokens,
                            temperature=temperature,
                            thinking=thinking,
                            tool_choice=tool_choice,
                            timeout_s=timeout_s,
                        ):
                            emitted = True
                            if call is not None and _has_content(chunk):
                                call.first_chunk()
                            yield chunk
                    except LlmError as exc:
                        crashed = crashed or isinstance(exc, BREAKER_ERRORS)
                        if isinstance(exc, REQUEST_ERRORS):
                            raise
                        self._recorder.error(client_label(client), exc)
                        if emitted:
                            raise
                        last_error = exc
                        delay = self._policy.delay(
                            exc,
                            attempt,
                            deadline - self._clock(),
                            has_fallback=self._any_available(candidates[index + 1 :], model)
                            or self._backup_available(backup_model),
                        )
                        if delay is None:
                            break
                        _log_retry(client, exc, attempt, delay)
                        await self._sleep(delay)
                    else:
                        breaker.record_success()
                        self._recorder.ok(client_label(client))
                        return
            except LlmError:
                _resolve_stream_breaker(breaker, crashed=crashed)
                raise
            except Exception:
                breaker.record_failure()
                raise
            except BaseException:
                breaker.cancel_probe()
                raise
            _resolve_stream_breaker(breaker, crashed=crashed)
            logger.warning(
                "llm: candidato %s descartado (%s)",
                client_label(client),
                type(last_error).__name__,
            )
        if last_error is not None:
            raise last_error
        # Ningun breaker dejo pasar: no se llama a un proveedor caido (el request
        # esperaria su timeout entero con la conexion a la base tomada).
        logger.warning("llm: sin candidatos disponibles para el stream")
        raise LlmTransientError("sin candidatos disponibles")


def _resolve_stream_breaker(breaker: CircuitBreaker, *, crashed: bool) -> None:
    """Resuelve el breaker de un candidato del stream que no termino bien."""
    if crashed:
        breaker.record_failure()
    else:
        breaker.record_success()


def _log_retry(client: LLMClient, exc: LlmError, attempt: int, delay: float) -> None:
    """Un reintento: el proveedor, el tipo de error, el intento que fallo y la espera.

    Nunca el texto del error (puede traer el del proveedor, regla #4a).
    """
    logger.info(
        "llm: reintento en %s tras %s (intento %d), espera %.2f s",
        client_label(client),
        type(exc).__name__,
        attempt + 1,
        delay,
    )


def _has_content(chunk: CompletionChunk) -> bool:
    """``True`` si el chunk trae texto, razonamiento o una tool (no solo uso o cierre)."""
    return bool(chunk.delta_text or chunk.reasoning_delta or chunk.tool_call_delta)
