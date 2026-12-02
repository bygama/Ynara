"use client";

import Link from "next/link";
import { useMemo } from "react";
import { useStartChat } from "@/features/chat/useStartChat";
import { buildAnticipations } from "../anticipations";
import { useAvisosStore } from "../avisosStore";
import { AnticipationCard } from "./AnticipationCard";

/**
 * Sección **Anticipación** de la vista Hoy: renderiza las anticipaciones
 * canned de Ynara entre el header y las Prioridades. Hoy solo la monta con
 * `FEATURES.avisos` (no hay endpoint de avisos todavía).
 *
 * Aceptar abre un chat con el pedido cargado (ahí Ynara sí puede hacerlo);
 * descartar la saca de Hoy y queda en /avisos, con "Deshacer".
 *
 * `aria-live="polite"` anuncia el cambio al stack de accesibilidad cuando
 * las cards aparecen o desaparecen dinámicamente.
 *
 * El link discreto "Ver todos los avisos" → `/avisos` **persiste aunque no
 * haya cards**: en mobile no hay sidebar ni tab para /avisos, así que es el
 * único acceso a esa pantalla (antes la sección entera se ocultaba al
 * descartar todo y /avisos quedaba inalcanzable).
 */
export function AnticipationsSection() {
  const initial = useMemo(() => buildAnticipations(), []);
  // Estado compartido (store): lo que pasa acá se refleja en /avisos y baja el
  // badge del sidebar — antes era estado local desincronizado.
  const resolved = useAvisosStore((s) => s.resolved);
  const resolve = useAvisosStore((s) => s.resolve);
  const startChat = useStartChat();

  const visible = initial.filter((a) => !resolved.has(a.id));

  return (
    <section aria-live="polite" className="flex flex-col gap-3">
      {visible.map((anticipation) => (
        <AnticipationCard
          key={anticipation.id}
          anticipation={anticipation}
          onAccept={(prompt) => {
            resolve(anticipation.id, "chat");
            startChat(anticipation.mode, prompt);
          }}
          onDismiss={() => resolve(anticipation.id, "descartado")}
        />
      ))}
      {/* Link discreto hacia /avisos — accesible en mobile donde no hay sidebar peek */}
      <Link
        href="/avisos"
        className="self-end text-caption text-[var(--color-ink-soft)] underline-offset-2 transition-colors hover:text-[var(--color-ink)] hover:underline"
      >
        Ver todos los avisos
      </Link>
    </section>
  );
}
