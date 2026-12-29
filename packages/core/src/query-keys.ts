/**
 * Factory de query keys de TanStack Query, compartida web + mobile
 * (ADR-012). Keys jerárquicas y tipadas en un solo lugar: las queries y la
 * invalidación leen de acá, así no se desincronizan strings sueltos regados
 * por la app.
 *
 * Convención: `qk.<dominio>.<vista>(...)` devuelve un array `as const`
 * estable. La invalidación por prefijo funciona sola (TanStack matchea por
 * inicio del array): invalidar `qk.agenda.all()` alcanza a los rangos, que
 * cuelgan de él. Ojo con memoria: `qk.memory.all()` es `["memory", "list", …]`
 * y NO alcanza detalle, referencias ni búsqueda; para esos están los prefijos
 * `details()`, `refs()` y `searches()`.
 *
 * Los dominios se van sumando a medida que cada fase conecta su backend
 * (Memoria → Fase C; Sesiones ya existen; Tareas/Agenda → mock primero).
 */
export const qk = {
  profile: {
    /** Perfil propio (`GET /v1/auth/me`). Singleton por sesión. */
    me: () => ["profile", "me"] as const,
    /** Desafío del borrado con Google (`POST /v1/users/me/delete-challenge`). */
    deleteChallenge: () => ["profile", "delete-challenge"] as const,
    /** Desafío para crear la contraseña con Google (`POST /v1/auth/password/set/challenge`). */
    passwordChallenge: () => ["profile", "password-challenge"] as const,
  },
  modes: {
    /** Catálogo de modos (`GET /v1/modes`), con `auto_mode_enabled`. */
    catalog: () => ["modes", "catalog"] as const,
  },
  sessions: {
    all: () => ["sessions"] as const,
    detail: (id: string) => ["sessions", id] as const,
  },
  memory: {
    all: (filters?: { layer?: string }) => ["memory", "list", filters ?? {}] as const,
    detail: (layer: string, ref: string) => ["memory", "detail", layer, ref] as const,
    /**
     * Un recuerdo pedido por su referencia (los «N recuerdos» de un turno). Otra
     * forma que `detail`: distingue «ya no está» (404) de un error.
     */
    ref: (layer: string, ref: string) => ["memory", "ref", layer, ref] as const,
    /** Prefijo de todos los recuerdos pedidos por referencia (para limpiarlos juntos). */
    refs: () => ["memory", "ref"] as const,
    search: (q: string) => ["memory", "search", q] as const,
    /** Prefijo de todos los detalles (para limpiarlos juntos). */
    details: () => ["memory", "detail"] as const,
    /** Prefijo de todas las búsquedas (para limpiarlas juntas). */
    searches: () => ["memory", "search"] as const,
  },
  today: {
    tasks: () => ["today", "tasks"] as const,
    suggestions: () => ["today", "suggestions"] as const,
    recap: () => ["today", "recap"] as const,
  },
  agenda: {
    all: () => ["agenda", "events"] as const,
    /** Los eventos de un rango `[from, to)`. Cuelga de `all()`: invalidarlo lo alcanza. */
    range: (from: string, to: string) => ["agenda", "events", { from, to }] as const,
    /**
     * Un evento suelto. No cuelga de `all()` a propósito: debajo de esa hay listas, y
     * `useDeleteEventById` las filtra como tales. Editar y borrar lo invalidan aparte.
     */
    event: (id: string) => ["agenda", "event", id] as const,
  },
  reminders: {
    all: () => ["reminders"] as const,
  },
  push: {
    /** Clave pública VAPID (`GET /v1/push/config`). */
    config: () => ["push", "config"] as const,
    /** Estado de los avisos en este dispositivo (permiso y suscripción del navegador). */
    device: () => ["push", "device"] as const,
  },
  billing: {
    /** El plan, la suscripción y el uso de hoy (`GET /v1/billing/me`, ADR-043). */
    me: () => ["billing", "me"] as const,
  },
  integrations: {
    /** Estado de Google Calendar (`GET /v1/integrations/google-calendar`, ADR-041). */
    googleCalendar: () => ["integrations", "google-calendar"] as const,
  },
} as const;
