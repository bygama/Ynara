import type { Query, QueryClient } from "@tanstack/react-query";
import { FEATURES } from "@/lib/features";

/** Lo que puede cambiar con la app en segundo plano: lo hace Ynara, un aviso u otro dispositivo. */
const LIVE_DOMAINS = new Set<unknown>(["today", "agenda", "reminders"]);

const TEXT_FIELD =
  'textarea, [contenteditable="true"], input:not([type="checkbox"], [type="radio"], [type="button"], [type="submit"])';

/** ¿La persona está en medio de algo? Escribiendo, o con una hoja o un diálogo abiertos. */
function isBusy(): boolean {
  return (
    document.activeElement?.matches(TEXT_FIELD) === true ||
    document.querySelector("dialog[open]") !== null
  );
}

/**
 * `refetchOnWindowFocus` de la app: al volver se refrescan Hoy, Agenda y los
 * recordatorios, si ya venció su `staleTime`. Nada más (buscar en la memoria cuesta en
 * cada pedido), y nunca debajo de algo que se está editando o guardando. Con el diseño de
 * siempre no se refresca nada, como antes.
 */
export function refetchOnReturn(client: QueryClient, query: Query): boolean {
  return (
    FEATURES.newDesign &&
    LIVE_DOMAINS.has(query.queryKey[0]) &&
    client.isMutating() === 0 &&
    !isBusy()
  );
}
