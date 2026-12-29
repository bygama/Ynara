/**
 * A dónde volver después del login. El destino viaja en `?next=`, que cualquiera puede
 * escribir en un link: solo se acepta una ruta de este panel, nunca otra página.
 */
const PARAM = "next";

/** `/login` con la pantalla actual anotada; el inicio no hace falta anotarlo. */
export function loginPath(current: string, reason?: "forbidden"): string {
  const params = new URLSearchParams();
  if (reason) params.set("reason", reason);
  const next = safeNext(current);
  if (next !== "/") params.set(PARAM, next);
  const query = params.toString();
  return query ? `/login?${query}` : "/login";
}

/** La ruta pedida si es de este panel; si no, el inicio. */
export function safeNext(raw: string | null): string {
  if (!raw?.startsWith("/")) return "/";
  const base = "http://panel.invalid";
  let url: URL;
  try {
    // El parser del navegador resuelve los disfraces de otro sitio (`//x`, `/\x`).
    url = new URL(raw, base);
  } catch {
    return "/";
  }
  if (url.origin !== base || url.pathname.replace(/\/+$/, "") === "/login") return "/";
  // Una ruta como `/.//x` se normaliza a `//x`, que como destino es otro sitio.
  if (url.pathname.startsWith("//")) return "/";
  return `${url.pathname}${url.search}`;
}

export function nextFrom(params: { get(name: string): string | null }): string {
  return safeNext(params.get(PARAM));
}
