import type { GoogleCalendarState } from "@ynara/shared-schemas";
import { HttpResponse, http } from "msw";
import { importGoogleEventsMock, removeGoogleEventsMock } from "@/features/agenda/mocks";
import { env } from "@/lib/env";

/**
 * Handlers MSW de Google Calendar (ADR-041 D7). Con `available: true`: conectar «trae» unos
 * eventos a la agenda del mock (de solo lectura) y desconectar los saca. El mock no habla con
 * Google: cualquier `code` no vacío conecta, y `no-refresh` simula el `no_refresh_token`.
 */
const apiUrl = (path: string) => `${env.NEXT_PUBLIC_API_URL}${path}`;
const PATH = "/v1/integrations/google-calendar";

let state: GoogleCalendarState = {
  available: true,
  connected: false,
  status: null,
  last_synced_at: null,
  imported_count: 0,
};

/** Vuelve la integración al estado inicial (tests). */
export function resetIntegrationsMocks(): void {
  state = {
    available: true,
    connected: false,
    status: null,
    last_synced_at: null,
    imported_count: 0,
  };
  removeGoogleEventsMock();
}

function synced(): GoogleCalendarState {
  const imported_count = importGoogleEventsMock();
  state = {
    available: true,
    connected: true,
    status: "connected",
    last_synced_at: new Date().toISOString(),
    imported_count,
  };
  return state;
}

export const integrationsHandlers = [
  http.get(apiUrl(PATH), () => HttpResponse.json(state)),

  http.post(apiUrl(PATH), async ({ request }) => {
    const json = (await request.json().catch(() => null)) as { code?: unknown } | null;
    if (typeof json?.code !== "string" || json.code.length === 0) {
      return HttpResponse.json(
        { detail: { code: "invalid_code", message: "código inválido" } },
        { status: 400 },
      );
    }
    if (json.code === "no-refresh") {
      return HttpResponse.json(
        { detail: { code: "no_refresh_token", message: "sin refresh token" } },
        { status: 400 },
      );
    }
    return HttpResponse.json(synced());
  }),

  http.post(apiUrl(`${PATH}/sync`), () => {
    if (!state.connected) {
      return HttpResponse.json({ detail: "sin conexión" }, { status: 409 });
    }
    return HttpResponse.json(synced());
  }),

  http.delete(apiUrl(PATH), () => {
    removeGoogleEventsMock();
    state = { ...state, connected: false, status: null, last_synced_at: null, imported_count: 0 };
    return new HttpResponse(null, { status: 204 });
  }),
];
