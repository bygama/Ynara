import type { AccountExport, ApiErrorBody, OnboardingOut, UserOut } from "@ynara/shared-schemas";
import {
  AccountDeleteRequestSchema,
  UserPreferencesSchema,
  UserUpdateSchema,
} from "@ynara/shared-schemas";
import { HttpResponse, http } from "msw";
import { buildEvents } from "@/features/agenda/mocks";
import { buildMemoryList } from "@/features/memory/mocks";
import { buildTasks } from "@/features/today/mocks";
import { env } from "@/lib/env";

/**
 * Handlers MSW del perfil (`PATCH /v1/users/me`).
 *
 * Mantiene un `currentUser` mutable seedeado con datos de demo; valida el body
 * con `UserUpdateSchema` (mirror del Pydantic del backend) y aplica solo los
 * campos enviados (`exclude_none`). Espeja el contrato real — al apuntar al
 * backend real (apagar mocks) la UI no cambia.
 */

const apiUrl = (path: string) => `${env.NEXT_PUBLIC_API_URL}${path}`;

// Usuario de demo seedeado. UUID estable para que los links de prueba no roten.
// `preferences` espeja la columna JSONB operativa (modos + a11y) que el backend
// devuelve desde G2: un usuario demo ya onboardeado tiene modos y a11y elegidos.
function initialUser(): UserOut {
  return {
    id: "0193f010-0000-7000-8000-000000000001",
    email: "mateo@ynara.app",
    display_name: "Mateo",
    is_ephemeral: false,
    onboarding_completed: true,
    time_zone: "America/Argentina/Buenos_Aires",
    retention_sensitive_days: 365,
    preferences: {
      interested_modes: ["productividad", "estudio"],
      a11y: { text_size: "md", high_contrast: false, motion: "auto" },
    },
    created_at: "2025-01-01T00:00:00+00:00",
    updated_at: new Date().toISOString(),
    has_password: true,
    has_google: false,
  };
}

let currentUser: UserOut = initialUser();

/** Lo que ya sembró la bienvenida: los hechos van una sola vez y la dedicación se reemplaza. */
let seeded: { facts: boolean; dedication: unknown } = { facts: false, dedication: null };

/** Qué pasa con lo que contó la persona, como `seed_onboarding_memory` del backend. */
function seedMemory(
  intake: Record<string, unknown>,
): Pick<OnboardingOut, "facts_saved" | "facts_failed" | "facts_skipped"> {
  if (currentUser.preferences.memory_paused) {
    return { facts_saved: 0, facts_failed: 0, facts_skipped: "paused" };
  }
  const filled = (value: unknown) => typeof value === "string" && value.trim() !== "";
  const about = (intake.about ?? {}) as Record<string, unknown>;
  const mood =
    (Array.isArray(intake.mood) && intake.mood.some(filled)) || filled(intake.mood_free_text);
  const facts = [
    mood,
    ...["study_what", "work_what", "purpose", "interests"].map((key) => filled(about[key])),
  ].filter(Boolean).length;
  const already = facts > 0 && seeded.facts;
  const newDedication = about.dedication != null && about.dedication !== seeded.dedication;
  seeded = {
    facts: seeded.facts || facts > 0,
    dedication: about.dedication ?? seeded.dedication,
  };
  return {
    facts_saved: (already ? 0 : facts) + (newDedication ? 1 : 0),
    facts_failed: 0,
    facts_skipped: already ? "already_saved" : null,
  };
}

/**
 * El usuario de demo tal como está ahora (con lo que guardó `PATCH /v1/users/me`).
 * Lo devuelve también `GET /v1/auth/me` (`lib/api.mocks.ts`): así los ajustes
 * guardados no vuelven atrás al recargar el perfil con MSW.
 */
export function getCurrentUser(): UserOut {
  return currentUser;
}

/** Cómo entra la cuenta de demo (contraseña, Google o los dos). */
export function setMockSignInMethods(methods: { password: boolean; google: boolean }): void {
  currentUser = { ...currentUser, has_password: methods.password, has_google: methods.google };
}

/** Vuelve el perfil al estado inicial (tests que no dependen del orden). */
export function resetProfileMocks(): void {
  currentUser = initialUser();
  seeded = { facts: false, dedication: null };
}

function errorResponse(body: ApiErrorBody, status: number) {
  return HttpResponse.json(body, { status });
}

// IDs estables del export de demo (sesión, turno, recordatorio, dispositivo).
const EXPORT_IDS = {
  session: "0193f010-0000-7000-8000-0000000000a1",
  turn: "0193f010-0000-7000-8000-0000000000a2",
  reminder: "0193f010-0000-7000-8000-0000000000a3",
  device: "0193f010-0000-7000-8000-0000000000a4",
} as const;

/**
 * Export de la cuenta de demo, con la forma de `AccountExportSchema`. Memoria,
 * agenda y tareas salen de los seeds de cada feature (no de sus stores mutables:
 * son privados de cada mock), así que el export muestra los datos de arranque.
 * Todo es sintético.
 */
export function buildAccountExport(now: Date): AccountExport {
  const exportedAt = now.toISOString();
  const memory = buildMemoryList(now);
  const startedAt = new Date(now.getTime() - 60 * 60 * 1000).toISOString();
  return {
    version: 1,
    exported_at: exportedAt,
    profile: currentUser,
    memory: {
      version: 1,
      exported_at: exportedAt,
      semantic: memory.semantic.items,
      episodic: memory.episodic.items,
      procedural: memory.procedural.items,
    },
    sessions: [{ id: EXPORT_IDS.session, mode: "estudio", started_at: startedAt, ended_at: null }],
    turns: [
      {
        id: EXPORT_IDS.turn,
        session_id: EXPORT_IDS.session,
        role: "user",
        content: "Quiero repasar el capítulo 3.",
        seq: 0,
        created_at: startedAt,
      },
    ],
    events: buildEvents(now),
    tasks: buildTasks(now),
    reminders: [
      {
        id: EXPORT_IDS.reminder,
        text: "Mandar el borrador",
        remind_at: new Date(now.getTime() + 24 * 60 * 60 * 1000).toISOString(),
        status: "pending",
      },
    ],
    devices: [{ id: EXPORT_IDS.device, platform: "web", last_seen_at: exportedAt }],
  };
}

export const profileHandlers = [
  // `PATCH /v1/users/me` — update parcial del perfil propio. Valida con Zod y
  // aplica solo los campos presentes (exclude_none: un PATCH sin campos es no-op).
  http.patch(apiUrl("/v1/users/me"), async ({ request }) => {
    const json = await request.json().catch(() => null);
    const parsed = UserUpdateSchema.safeParse(json);

    if (!parsed.success) {
      const first = parsed.error.issues[0];
      return errorResponse(
        {
          error: "validation",
          detail: first?.message ?? "body inválido",
          field: first?.path[0] !== undefined ? String(first.path[0]) : undefined,
        },
        422,
      );
    }

    // Aplica solo los campos presentes (exclude_none).
    const update = parsed.data;
    if (update.display_name !== undefined) {
      currentUser = { ...currentUser, display_name: update.display_name };
    }
    if (update.onboarding_completed !== undefined) {
      currentUser = { ...currentUser, onboarding_completed: update.onboarding_completed };
    }
    if (update.retention_sensitive_days !== undefined) {
      currentUser = { ...currentUser, retention_sensitive_days: update.retention_sensitive_days };
    }
    // `preferences` se MERGEA como en el backend: cambia solo lo que viene (`a11y`
    // campo por campo), `null` es «no tocar» y los modos de interés no se pisan.
    if (update.preferences) {
      const { a11y, ...rest } = update.preferences;
      const preferences = { ...currentUser.preferences };
      for (const [key, value] of Object.entries(rest)) {
        if (value !== null && value !== undefined) Object.assign(preferences, { [key]: value });
      }
      // `a11y` solo se toca si trae al menos un valor (`services/preferences.py`).
      const a11yChanges = Object.entries(a11y ?? {}).filter(
        ([, value]) => value !== null && value !== undefined,
      );
      if (a11yChanges.length > 0) {
        // Sin a11y guardada, se parte de los valores por defecto.
        const merged = {
          text_size: "md" as const,
          high_contrast: false,
          motion: "auto" as const,
          ...preferences.a11y,
        };
        for (const [key, value] of a11yChanges) Object.assign(merged, { [key]: value });
        preferences.a11y = merged;
      }
      currentUser = { ...currentUser, preferences };
    }
    currentUser = { ...currentUser, updated_at: new Date().toISOString() };

    return HttpResponse.json(currentUser);
  }),

  // `POST /v1/onboarding` — cierra la bienvenida (ADR-026). Igual que el backend:
  // guarda lo operativo (nombre, modos y a11y) sobre las preferencias que había, lo marca
  // como onboardeado y dice cuánto del resto (mood, sobre-vos) se guardó en memoria.
  http.post(apiUrl("/v1/onboarding"), async ({ request }) => {
    const json = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    const invalid = () => errorResponse({ error: "validation", detail: "body inválido" }, 422);
    const displayName = json?.display_name;
    const preferences = UserPreferencesSchema.safeParse({
      interested_modes: json?.interested_modes,
      a11y: json?.a11y,
    });
    if (!json || typeof displayName !== "string" || displayName.length > 40) return invalid();
    if (!preferences.success) return invalid();
    if (!preferences.data.interested_modes?.length || !preferences.data.a11y) return invalid();

    currentUser = {
      ...currentUser,
      display_name: displayName,
      onboarding_completed: true,
      preferences: { ...currentUser.preferences, ...preferences.data },
      updated_at: new Date().toISOString(),
    };
    return HttpResponse.json({ ...currentUser, ...seedMemory(json) });
  }),

  // `GET /v1/users/me/export` — export completo de la cuenta, con los headers del
  // backend real. Sin rate-limit simulado: el 429 se cubre en los tests de TuView.
  http.get(apiUrl("/v1/users/me/export"), () =>
    HttpResponse.json(buildAccountExport(new Date()), {
      headers: {
        "Content-Disposition": 'attachment; filename="ynara-account-export.json"',
        "Cache-Control": "no-store",
      },
    }),
  ),

  // `POST /v1/users/me/delete-challenge` — desafío del borrado con Google (ADR-032 D6). El
  // mock no guarda nada: entrega un nonce cualquiera.
  http.post(apiUrl("/v1/users/me/delete-challenge"), () =>
    HttpResponse.json({ nonce: `mock-nonce-${Date.now()}` }),
  ),

  // `DELETE /v1/users/me` — borrado de la cuenta. El mock no tiene contraseñas ni
  // verifica tokens de Google: acepta cualquier `password` o `google_credential` no vacío
  // (204) y da 422 con un body inválido, como el backend. No borra
  // los stores de demo (son privados de cada feature); el front igual cierra la sesión.
  http.delete(apiUrl("/v1/users/me"), async ({ request }) => {
    const json = await request.json().catch(() => null);
    if (!AccountDeleteRequestSchema.safeParse(json).success) {
      return errorResponse({ error: "validation", detail: "body inválido" }, 422);
    }
    return new HttpResponse(null, { status: 204 });
  }),
];
