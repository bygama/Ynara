import {
  PushActionInSchema,
  PushSubscriptionDeleteSchema,
  PushSubscriptionInSchema,
} from "@ynara/shared-schemas";
import { HttpResponse, http } from "msw";
import { env } from "@/lib/env";
import { MOCK_SEED_KEY } from "./mockDevice";

/**
 * Handlers MSW de los avisos por Web Push. Guardan las suscripciones en memoria, la
 * prueba responde cuántas hay y los botones del aviso (`/v1/push/actions`) responden
 * 204. Con `{"noKeys": true}` en `localStorage["ynara.push.mock"]` el servidor no tiene
 * claves (`public_key: null`).
 */
const apiUrl = (path: string) => `${env.NEXT_PUBLIC_API_URL}${path}`;

/** Clave pública VAPID de ejemplo (un punto P-256 válido, sin uso real). */
export const MOCK_VAPID_PUBLIC_KEY =
  "BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U";

const endpoints = new Set<string>();

/** Vuelve los avisos del mock al estado inicial (tests). */
export function resetPushMocks(): void {
  endpoints.clear();
}

function serverHasKeys(): boolean {
  try {
    const seed = JSON.parse(globalThis.localStorage?.getItem(MOCK_SEED_KEY) ?? "{}") as {
      noKeys?: boolean;
    };
    return seed.noKeys !== true;
  } catch {
    return true;
  }
}

const invalid = () => HttpResponse.json({ detail: { code: "validation_error" } }, { status: 422 });

export const pushHandlers = [
  http.get(apiUrl("/v1/push/config"), () =>
    HttpResponse.json({ public_key: serverHasKeys() ? MOCK_VAPID_PUBLIC_KEY : null }),
  ),

  http.post(apiUrl("/v1/push/subscriptions"), async ({ request }) => {
    const parsed = PushSubscriptionInSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return invalid();
    endpoints.add(parsed.data.endpoint);
    return new HttpResponse(null, { status: 204 });
  }),

  http.delete(apiUrl("/v1/push/subscriptions"), async ({ request }) => {
    const parsed = PushSubscriptionDeleteSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return invalid();
    endpoints.delete(parsed.data.endpoint);
    return new HttpResponse(null, { status: 204 });
  }),

  // Los botones del aviso los llama el service worker, que con mocks no corre: el handler
  // está para probar el contrato a mano (`fetch` desde la consola).
  http.post(apiUrl("/v1/push/actions"), async ({ request }) => {
    const parsed = PushActionInSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return invalid();
    return new HttpResponse(null, { status: 204 });
  }),

  http.post(apiUrl("/v1/push/test"), () =>
    HttpResponse.json({ sent: endpoints.size }, { status: 202 }),
  ),
];
