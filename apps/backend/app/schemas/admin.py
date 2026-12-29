"""Schemas Pydantic de las métricas del panel admin (/v1/admin/*).

DTOs de salida de los 6 endpoints de dashboard. Heredan ``YnaraBaseModel`` (strict +
from_attributes + extra=forbid) y emiten **snake_case** (la convención del repo; el
front matchea por nombre, no por alias). NO reutilizan ``schemas/memory.py`` ni
``schemas/audit.py`` (sagrados).

Privacidad (regla #4): estos DTOs son **agregados** (COUNT/GROUP BY) + metadata opaca.
NUNCA exponen contenido de memoria descifrado, ``record_hash`` ni PII (el nombre y el mail
tapado van solo en ``app/schemas/admin_people.py``). El ``AdminAuditRow``
omite ``record_hash`` y ``target_id`` **del schema** (no solo del render): ver
``app/schemas/admin_api.py``.
"""

from __future__ import annotations

from datetime import date, datetime
from typing import Literal
from uuid import UUID

from app.enums import AuditOperation, MemoryLayer, Mode
from app.llm.clients.provider_calls import ProviderErrorKind
from app.schemas.base import YnaraBaseModel
from app.services.plans import Plan

# Dirección de un delta entre el período actual y el anterior.
DeltaDirection = Literal["up", "down", "flat"]


class Delta(YnaraBaseModel):
    """Variación porcentual + dirección entre el período actual y el anterior.

    ``previous`` es el valor crudo del período anterior: con pocos usuarios dice más que
    el porcentaje.
    """

    pct: float
    direction: DeltaDirection
    previous: int


class TimePoint(YnaraBaseModel):
    """Un punto de una serie temporal (conteo por día)."""

    date: str
    value: int


# ---------------------------------------------------------------------------
# 4.1 GET /v1/admin/overview
# ---------------------------------------------------------------------------


class KpiValueDelta(YnaraBaseModel):
    """Un KPI con su valor y delta."""

    value: int
    delta: Delta


class KpiValueDeltaSpark(YnaraBaseModel):
    """Un KPI con valor, delta y sparkline."""

    value: int
    delta: Delta
    spark: list[int]


class OverviewKpis(YnaraBaseModel):
    """Los 4 KPIs del overview."""

    users_total: KpiValueDelta
    sessions: KpiValueDeltaSpark
    memories: KpiValueDelta  # suma de las 3 capas
    audit_events: KpiValueDelta


class ModeCount(YnaraBaseModel):
    """Conteo de sesiones por modo (mix)."""

    mode: Mode
    value: int


class AuditPreviewRow(YnaraBaseModel):
    """Fila mini del preview de audit en el overview (sin record_hash / target_id)."""

    id: UUID
    created_at: datetime
    operation: AuditOperation
    target_layer: MemoryLayer
    origin_mode: Mode | None
    sensitive: bool


class AdminOverviewOut(YnaraBaseModel):
    """Respuesta de ``GET /v1/admin/overview``."""

    kpis: OverviewKpis
    sessions_series: list[TimePoint]
    mode_mix: list[ModeCount]
    audit_preview: list[AuditPreviewRow]


# ---------------------------------------------------------------------------
# 4.2 GET /v1/admin/users
# ---------------------------------------------------------------------------


class ActivityMetric(YnaraBaseModel):
    """DAU/WAU/MAU: valor + delta + sparkline (personas distintas por día)."""

    value: int
    delta: Delta
    spark: list[int]


class UsersActivity(YnaraBaseModel):
    """Actividad aproximada por sesiones (gap #1: no hay last_seen)."""

    dau: ActivityMetric
    wau: ActivityMetric
    mau: ActivityMetric
    is_approximate: Literal[True]


class HeatmapCell(YnaraBaseModel):
    """Una celda del heatmap de actividad (GitHub-style)."""

    date: str
    count: int
    level: int


class Conversion(YnaraBaseModel):
    """Conversión efímero -> registrado (estimada: sin timestamp de conversión)."""

    ephemeral: int
    registered: int
    conversion_pct: float
    is_estimate: Literal[True]


class SignupPoint(YnaraBaseModel):
    """Conteo de signups por día (``users.created_at``)."""

    date: str
    count: int


class UsersPeople(YnaraBaseModel):
    """Las personas en el rango pedido y en el período anterior.

    ``total`` son todas las cuentas; ``new``, las creadas en el rango; ``active``, las
    personas distintas que iniciaron una sesión, y ``active_series``, cuántas por día.
    """

    total: int
    new: int
    previous_new: int
    active: int
    previous_active: int
    active_series: list[TimePoint]


class AdminUsersOut(YnaraBaseModel):
    """Respuesta de ``GET /v1/admin/users``."""

    activity: UsersActivity
    heatmap: list[HeatmapCell]
    conversion: Conversion
    signups: list[SignupPoint]
    people: UsersPeople


# ---------------------------------------------------------------------------
# 4.3 GET /v1/admin/modes
# ---------------------------------------------------------------------------


class ModeMixRow(YnaraBaseModel):
    """Mix de sesiones por modo: conteo + porcentaje."""

    mode: Mode
    sessions: int
    pct: float


class ModeDurationRow(YnaraBaseModel):
    """Duración media por modo (solo sesiones cerradas) + abiertas aparte."""

    mode: Mode
    avg_minutes: float
    closed_sessions: int
    open_sessions: int


class AdminModesOut(YnaraBaseModel):
    """Respuesta de ``GET /v1/admin/modes``."""

    total: int
    mix: list[ModeMixRow]
    duration: list[ModeDurationRow]


# ---------------------------------------------------------------------------
# 4.4 GET /v1/admin/moat
# ---------------------------------------------------------------------------


class MoatCounts(YnaraBaseModel):
    """Conteo por capa de memoria (NUNCA se descifra contenido)."""

    semantic: int
    episodic: int
    procedural: int


class MoatDeltas(YnaraBaseModel):
    """Delta por capa de memoria."""

    semantic: Delta
    episodic: Delta
    procedural: Delta


class LayerGrowth(YnaraBaseModel):
    """Serie de crecimiento de una capa de memoria."""

    key: MemoryLayer
    points: list[TimePoint]


class ConfidenceBucket(YnaraBaseModel):
    """Un bucket del histograma de ``confidence`` procedural."""

    range: str
    count: int


class ProceduralHealth(YnaraBaseModel):
    """Salud de la memoria procedural: stale vs sano + histograma de confidence."""

    stale_count: int
    healthy_count: int
    confidence_buckets: list[ConfidenceBucket]


class RecentEpisodic(YnaraBaseModel):
    """Metadata de un episodio reciente (sin ``summary`` descifrado)."""

    id: UUID
    occurred_at: datetime
    is_sensitive: bool


class Consolidation(YnaraBaseModel):
    """Estado de consolidación: backlog + episodios recientes (solo metadata)."""

    backlog: int
    recent_episodic: list[RecentEpisodic]


class AdminMoatOut(YnaraBaseModel):
    """Respuesta de ``GET /v1/admin/moat``."""

    counts: MoatCounts
    deltas: MoatDeltas
    growth: list[LayerGrowth]
    procedural: ProceduralHealth
    consolidation: Consolidation


# ---------------------------------------------------------------------------
# 4.6 GET /v1/admin/system
# ---------------------------------------------------------------------------


class SystemGuard(YnaraBaseModel):
    """Guard anti-prod-en-dev (db_guard)."""

    active: bool
    db_target: str
    is_prod_in_dev: bool


class ServiceStatus(YnaraBaseModel):
    """Estado de un servicio de infra (postgres / redis)."""

    up: bool
    latency_ms: float
    detail: str
    checked_at: datetime


class SystemServices(YnaraBaseModel):
    """Estado de los servicios de infra."""

    postgres: ServiceStatus
    redis: ServiceStatus


class SystemRuntime(YnaraBaseModel):
    """Inventario de runtime/config no sensible (el modelo de embeddings va en ``ai``)."""

    models: list[str]
    modes: list[str]
    schema_head: str
    build_version: str


# Modo de un cliente de IA (``LLM_BACKEND`` / ``EMBEDDING_BACKEND``, ADR-028): ``fake``
# es el determinista sin red de dev y CI; ``api``, el proveedor real.
AiBackend = Literal["fake", "api"]
# Estado de un proveedor de IA: ``ok`` (respondió el health), ``down`` (no respondió)
# o ``unconfigured`` (con el backend ``fake`` no se sondea: el proveedor no está en uso).
AiStatus = Literal["ok", "down", "unconfigured"]


class SystemModelRoute(YnaraBaseModel):
    """Un alias de Ynara y el id del modelo que lo sirve en el proveedor."""

    alias: str
    model_id: str


class SystemLastCall(YnaraBaseModel):
    """Cómo terminaron las últimas llamadas reales a un proveedor, según lo anotado.

    El último ok y el último error son independientes: el más nuevo de los dos dice cómo
    está. ``no_credit`` incluye el tope de gasto de la cuenta. Se guarda 7 días.
    """

    last_ok_at: datetime | None
    last_error_at: datetime | None
    last_error_kind: ProviderErrorKind | None


class SystemLlmProvider(YnaraBaseModel):
    """Un proveedor de ``LLM_PROVIDERS`` (sin su credencial).

    ``host`` es solo el host de la URL base: sin esquema, puerto, path ni usuario. La
    credencial (``LLM_API_KEY_<NAME>``) nunca sale del backend (regla #2).

    ``status`` es el health (responde o no), que da ``ok`` aunque la cuenta no tenga
    crédito; ``last_call`` es lo que pasó con las llamadas de verdad, o ``None`` si no hay
    registro o Redis no responde.
    """

    name: str
    host: str
    models: list[SystemModelRoute]
    status: AiStatus
    last_call: SystemLastCall | None = None


class SystemLlm(YnaraBaseModel):
    """Cliente LLM: su modo y los proveedores en el orden de ``LLM_PROVIDERS``.

    El primero es el principal y el resto, el respaldo en ese orden.
    """

    backend: AiBackend
    providers: list[SystemLlmProvider]


class SystemEmbeddings(YnaraBaseModel):
    """Cliente de embeddings: modo, host, modelo, dimensión del vector y estado.

    ``host`` sale de ``EMBEDDING_BASE_URL`` con el mismo recorte que el de un proveedor
    LLM; ``None`` si no hay URL (el fake no la necesita). Nunca lleva la credencial.
    """

    backend: AiBackend
    host: str | None
    model: str
    dim: int
    status: AiStatus


class SystemAi(YnaraBaseModel):
    """Proveedores de IA del runtime (ADR-028): el LLM y los embeddings."""

    llm: SystemLlm
    embeddings: SystemEmbeddings


class AdminSystemOut(YnaraBaseModel):
    """Respuesta de ``GET /v1/admin/system``."""

    guard: SystemGuard
    services: SystemServices
    runtime: SystemRuntime
    ai: SystemAi


# ---------------------------------------------------------------------------
# GET /v1/admin/usage — tokens y costo del modelo por día, usuario y modelo
# ---------------------------------------------------------------------------


class UsageDayRow(YnaraBaseModel):
    """Uso de un modelo por un usuario en un día (``llm_usage_daily``).

    ``user_id`` es opaco (sin email). ``unknown_calls`` son llamadas que respondieron sin
    informar el uso: están en ``calls`` pero no en los tokens (desconocido, no cero).

    El costo va en micro-USD (1 USD = 1.000.000). ``cost_micros`` es el guardado; lo que le
    falta va aparte y sin sumar: ``estimated_cost_micros`` es lo que el tope diario le cobra
    a las ``estimated_calls`` (uso desconocido, modelo con precio), y las ``uncosted_calls``
    no tienen costo de ninguna forma (modelo sin precio, o fila anterior a que se guardara).
    ``model_priced`` dice si el modelo tiene precio hoy. ``plan`` es el plan de HOY del
    usuario, no el que tenía ese día.
    """

    day: date
    user_id: UUID
    model: str
    prompt_tokens: int
    completion_tokens: int
    total_tokens: int
    calls: int
    unknown_calls: int
    cost_micros: int
    model_priced: bool
    estimated_calls: int
    estimated_cost_micros: int
    uncosted_calls: int
    plan: Plan


class UsageMonth(YnaraBaseModel):
    """El gasto de todos en el mes calendario en curso, no importa cuántos ``days`` se pidan.

    ``start`` es el día 1 en ``timezone``. Los demás campos, como en ``UsageDayRow``: si
    ``estimated_calls`` o ``uncosted_calls`` no son 0, ``cost_micros`` está incompleto.
    """

    start: date
    cost_micros: int
    estimated_calls: int
    estimated_cost_micros: int
    uncosted_calls: int


class AdminUsageOut(YnaraBaseModel):
    """Uso del modelo en los últimos ``days`` días, con el tope diario vigente.

    ``timezone`` es el huso en que se corta el día (el del tope). ``rows`` va del día
    más nuevo al más viejo y, dentro del día, de más a menos tokens. ``since`` y ``today``
    son el primer y el último día del período (inclusive), en ``timezone``.
    ``monthly_budget_usd`` es informativo: no corta nada.
    """

    daily_token_limit: int
    timezone: str
    days: int
    since: date
    today: date
    monthly_budget_usd: float
    month: UsageMonth
    rows: list[UsageDayRow]
