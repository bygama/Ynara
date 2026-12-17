"""Enums compartidos cross-domain de Ynara.

Convención: los enums que aparecen en columnas de DB y en payloads de API
(o en routing LLM) viven acá, no duplicados por dominio. Pydantic schemas
y modelos SQLAlchemy importan desde este archivo.

Ownership de tipos PostgreSQL: cada enum se materializa como tipo PG
nativo (``native_enum=True``). El nombre del tipo + su creación van
asignados a **una sola** declaración SQLAlchemy "dueña" (con
``create_type=True``, default). Cualquier otro modelo que reuse el
mismo enum debe pasar ``create_type=False`` para evitar duplicar la
creación en Alembic. La asignación dueño está documentada en cada
clase abajo.
"""

from __future__ import annotations

from enum import StrEnum


def enum_values(enum_cls: type[StrEnum]) -> list[str]:
    """``values_callable`` para las columnas ``Enum`` nativas de Postgres.

    Sin esto SQLAlchemy materializa el tipo PG usando los *nombres* de los
    miembros (``PRODUCTIVIDAD``), no sus ``.value`` (``productividad``). Eso
    rompería los inserts del ORM y divergiría de lo que habla la API (Pydantic
    serializa StrEnum por ``.value``) y de la tabla de ``docs/MODELS.md``.
    Cada ``Enum(...)`` del modelo pasa ``values_callable=enum_values``.
    """
    return [member.value for member in enum_cls]


class Mode(StrEnum):
    """Modos de Ynara. Ver ``ynara.config.json[modes]`` y ADR-002.

    Tipo PG ``mode_enum`` — dueño: ``ChatSession.mode`` en
    ``app/models/session.py`` (``create_type=True``). Otros consumidores
    (``AuditLog.origin_mode`` en ``app/models/audit.py``) usan
    ``create_type=False``. La migración inicial crea los 4 tipos enum
    explícitamente antes de cualquier tabla (``create_type=False`` en
    todas las columnas), así que el orden de las tablas no condiciona la
    creación del enum; las FK sí imponen ``users`` -> ``sessions`` ->
    ``episodic``/``semantic``.
    """

    PRODUCTIVIDAD = "productividad"
    ESTUDIO = "estudio"
    BIENESTAR = "bienestar"
    VIDA = "vida"
    MEMORIA = "memoria"


class MemoryLayer(StrEnum):
    """Capa de memoria. Ver ``docs/product/MEMORY.md`` y ADR-003.

    Tipo PG ``memory_layer_enum`` — dueño: ``AuditLog.target_layer`` en
    ``app/models/audit.py`` (único consumidor por ahora,
    ``create_type=True``).
    """

    SEMANTIC = "semantic"
    EPISODIC = "episodic"
    PROCEDURAL = "procedural"


class LlmModel(StrEnum):
    """Modelo LLM que actuó como origen de una operación, de antes de ADR-028. Ver ADR-002.

    Tipo PG ``llm_model_enum`` — dueño: ``AuditLog.origin_model``
    (único consumidor, ``create_type=True``). Solo lo llevan las filas viejas de
    ``audit_log``: con la inferencia por API (ADR-028) el modelo es un id de texto
    del proveedor y va en ``AuditLog.origin_model_id``. Los valores no se quitan
    (el tipo PG y las filas existentes los siguen usando).
    """

    GEMMA = "gemma"
    QWEN = "qwen"


class AuditOperation(StrEnum):
    """Operaciones registradas en audit_log.

    Tipo PG ``audit_operation_enum`` — dueño: ``AuditLog.operation``
    (único consumidor por ahora, ``create_type=True``).
    """

    READ = "read"
    WRITE = "write"
    UPDATE = "update"
    DELETE = "delete"


class TurnRole(StrEnum):
    """Rol de un turno de conversación persistido en ``conversation_turns``.

    Tipo PG ``turn_role_enum`` — dueño: ``ConversationTurn.role`` en
    ``app/models/conversation_turn.py`` (único consumidor por ahora,
    ``create_type=True``). ``conversation_turns`` es una tabla OPERATIVA
    (buffer transitorio que se purga tras la consolidación episódica), no
    sagrada; pero su ``content`` viaja cifrado AES-256-GCM per-user igual que
    la memoria del moat (regla #4).
    """

    USER = "user"
    MODEL = "model"


class EventStatus(StrEnum):
    """Estado de un evento de agenda. Ver ``packages/shared-schemas/src/agenda.ts``
    y ADR-023.

    Tipo PG ``event_status_enum`` — dueño: ``CalendarEvent.status`` en
    ``app/models/calendar_event.py`` (único consumidor por ahora,
    ``create_type=True``). ``confirmed`` es el estado inicial; ``tentative`` =
    sin confirmar; ``cancelled`` se muestra tachado (el front no lo borra).
    """

    CONFIRMED = "confirmed"
    TENTATIVE = "tentative"
    CANCELLED = "cancelled"


class EventSource(StrEnum):
    """De dónde viene un evento de agenda (ADR-041 D3).

    Tipo PG ``event_source_enum`` — dueño: ``CalendarEvent.source``. ``ynara`` es un
    evento propio (editable); ``google`` lo importó la sincronización con Google Calendar
    y es de solo lectura en Ynara.
    """

    YNARA = "ynara"
    GOOGLE = "google"


class GoogleCalendarLinkStatus(StrEnum):
    """Estado de la conexión con Google Calendar (ADR-041 D2).

    Tipo PG ``google_calendar_link_status_enum`` — dueño:
    ``GoogleCalendarLink.status``. ``revoked``: la persona quitó el acceso desde Google
    (o venció) y hay que reconectar; ``error``: la última sincronización falló por otra
    causa y el beat la reintenta.
    """

    CONNECTED = "connected"
    REVOKED = "revoked"
    ERROR = "error"


class DevicePlatform(StrEnum):
    """Plataforma de un device token registrado para push. Ver ``DeviceToken``.

    Tipo PG ``device_platform_enum`` — dueño: ``DeviceToken.platform`` en
    ``app/models/device_token.py`` (único consumidor por ahora, pero la migración lo
    crea explícitamente con ``create_type=False`` en la columna, mismo patrón que
    ``task_status_enum`` / ``event_status_enum``). Identifica el destino del envío
    (FCM/APNS/web push). Hoy solo `web` recibe avisos (Web Push, ADR-042).
    """

    IOS = "ios"
    ANDROID = "android"
    WEB = "web"


class ReminderStatus(StrEnum):
    """Estado de un recordatorio (``reminders``). Ver el tool ``reminder.set``/``list``.

    Tipo PG ``reminder_status_enum`` — dueño: ``Reminder.status`` en
    ``app/models/reminder.py`` (único consumidor por ahora, pero la migración lo crea
    explícitamente con ``create_type=False`` en la columna, mismo patrón que
    ``task_status_enum`` / ``event_status_enum``). ``pending`` es el estado inicial que
    fija el server al crear; el scheduler lo pasa a ``sent`` cuando despacha el aviso; el
    usuario puede pasarlo a ``cancelled`` (no se despacha) o a ``done`` (lo dio por hecho
    desde la pantalla; tampoco se despacha). Deshacer es volver a ``pending``.
    """

    PENDING = "pending"
    SENT = "sent"
    CANCELLED = "cancelled"
    DONE = "done"


class TaskStatus(StrEnum):
    """Estado de una tarea/prioridad del día. Ver
    ``packages/shared-schemas/src/today.ts`` (``TaskStatusSchema``) y el dominio
    TAREAS (Fase D1, espejo de Agenda/ADR-023).

    Tipo PG ``task_status_enum`` — dueño: ``Task.status`` en
    ``app/models/task.py`` (único consumidor por ahora, pero la migración lo crea
    explícitamente con ``create_type=False`` en la columna, mismo patrón que
    ``event_status_enum``). ``pending`` es el estado inicial que fija el server al
    crear; el ``PATCH`` togglea entre ``pending`` y ``done`` (el check del front).
    """

    PENDING = "pending"
    DONE = "done"


class TaskPriority(StrEnum):
    """Prioridad de una tarea: ``normal`` o ``alta`` («lo importante» de Hoy).

    Tipo PG ``task_priority_enum`` — dueño: ``Task.priority`` en ``app/models/task.py``
    (único consumidor; la migración lo crea explícitamente y la columna pasa
    ``create_type=False``, mismo patrón que ``task_status_enum``). ``normal`` es el
    default del server (``server_default``), así las filas viejas y un alta que no la
    manda quedan en ``normal``.
    """

    NORMAL = "normal"
    ALTA = "alta"


class SubscriptionProvider(StrEnum):
    """Con quién se cobra una suscripción a Premium (ADR-043).

    Tipo PG ``subscription_provider_enum`` — dueño: ``Subscription.provider`` en
    ``app/models/subscription.py`` (la migración lo crea explícitamente y la columna pasa
    ``create_type=False``, mismo patrón que ``task_priority_enum``). Hoy solo Mercado Pago.
    """

    MERCADOPAGO = "mercadopago"


class SubscriptionStatus(StrEnum):
    """Estado de una suscripción, el mismo que informa Mercado Pago del preapproval (ADR-043).

    Tipo PG ``subscription_status_enum`` — dueño: ``Subscription.status``. ``pending``: creada,
    sin pagar todavía (Mercado Pago la cancela sola a los 3 meses); ``authorized``: activa,
    cobra cada mes; ``paused``: pausada (Mercado Pago la cancela a los 90 días); ``cancelled``:
    terminal, no vuelve a ningún otro estado.
    """

    PENDING = "pending"
    AUTHORIZED = "authorized"
    PAUSED = "paused"
    CANCELLED = "cancelled"
