/**
 * La cuenta que simulan los mocks de MSW (solo desarrollo y E2E), sembrada en
 * `localStorage` antes de cargar la app, como `ynara.billing.mock`:
 *
 * - `"nueva"`: recién salida de la bienvenida. Sin eventos, sin recuerdos y sin charlas.
 * - `"casi-vacia"`: como la nueva, pero con los pocos recuerdos que deja la bienvenida.
 * - `"llena"`: la de demostración con más de cien recuerdos, para ver las páginas de Memoria.
 *
 * Sin la llave (o con otro valor), la cuenta de demostración de siempre.
 */
export const ACCOUNT_MOCK_KEY = "ynara.mock.cuenta";

export type AccountMock = "nueva" | "casi-vacia" | "llena" | "demo";

export function accountMockSeed(): AccountMock {
  try {
    const raw = globalThis.localStorage?.getItem(ACCOUNT_MOCK_KEY);
    return raw === "nueva" || raw === "casi-vacia" || raw === "llena" ? raw : "demo";
  } catch {
    return "demo";
  }
}
