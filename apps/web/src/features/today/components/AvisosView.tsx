"use client";

import { useMemo } from "react";
import { HeroReveal } from "@/components/ui/HeroReveal";
import { LivingField } from "@/components/ui/LivingField";
import { useStartChat } from "@/features/chat/useStartChat";
import { useActiveMode } from "@/hooks/useActiveMode";
import { FEATURES } from "@/lib/features";
import { buildAnticipations } from "../anticipations";
import { useAvisosStore } from "../avisosStore";
import { AnticipationCard } from "./AnticipationCard";

/**
 * Vista **Avisos** — pantalla de anticipaciones proactivas de Ynara
 * (mockup screen-reminders.jsx / AvisosScreen). Sin endpoint todavía: la ruta
 * solo existe con `FEATURES.avisos`.
 *
 * Activos: cards glass reutilizando `AnticipationCard`. Aceptar abre un chat con
 * el pedido cargado; descartar lo pasa a "Ya vistos".
 * Ya vistos: filas calmas que dicen solo lo que hizo la persona ("Lo llevaste
 * al chat" / "Descartado", este último con "Deshacer"). Nunca afirman que
 * Ynara resolvió algo: desde acá no ejecuta nada.
 *
 * Sin gradientes de UI (guard §3.4): superficies glass con `--color-glass`
 * y fill AA-safe para texto blanco sobre color de modo.
 */
export function AvisosView() {
  const activeMode = useActiveMode();
  const initial = useMemo(() => buildAnticipations(), []);
  // Estado compartido (store): lo que pasa acá baja el badge del sidebar y saca
  // el aviso de Hoy — antes era estado local desincronizado de los otros dos.
  const resolved = useAvisosStore((s) => s.resolved);
  const resolve = useAvisosStore((s) => s.resolve);
  const restore = useAvisosStore((s) => s.restore);
  const startChat = useStartChat();

  const active = initial.filter((a) => !resolved.has(a.id));
  const seen = initial.filter((a) => resolved.has(a.id));

  const pendientes = active.length;
  const subline =
    pendientes > 0
      ? `Ynara se adelanta. ${pendientes} ${pendientes === 1 ? "cosa" : "cosas"} para hoy.`
      : "Todo al día.";

  return (
    <div className="relative isolate flex min-h-full flex-col">
      {/* Fondo vivo (variante depth: profundidad + atmósfera). */}
      <LivingField variant="depth" modeId={activeMode} />

      <HeroReveal className="mx-auto flex w-full max-w-[640px] flex-1 flex-col gap-8 px-6 pb-8 pt-10">
        {/* Header */}
        <div data-hero-reveal>
          <h1 className="text-title font-semibold leading-tight tracking-tight text-[var(--color-ink)]">
            Avisos
          </h1>
          <p className="mt-1.5 text-body-sm text-[var(--color-ink-soft)]">{subline}</p>
        </div>

        {/* Activos */}
        {active.length > 0 && (
          <section
            aria-label="Avisos activos"
            aria-live="polite"
            className="flex flex-col gap-3"
            data-hero-reveal
          >
            {active.map((anticipation) => (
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
          </section>
        )}

        {/* Ya vistos */}
        {seen.length > 0 && (
          <section aria-label="Avisos ya vistos" data-hero-reveal>
            <p className="mb-2 px-0.5 text-caption font-bold uppercase tracking-[0.14em] text-[var(--color-ink-soft)]">
              Ya vistos
            </p>
            <ul className="flex flex-col" aria-live="polite">
              {seen.map((a) => {
                const dismissed = resolved.get(a.id) === "descartado";
                return (
                  <li
                    key={a.id}
                    className="flex items-center gap-3 border-b border-[var(--color-border)] py-3 last:border-b-0"
                  >
                    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="truncate text-body-sm text-[var(--color-ink)]">
                        {a.text}
                      </span>
                      <span className="text-body-sm text-[var(--color-ink-soft)]">
                        {dismissed ? "Descartado" : "Lo llevaste al chat"}
                      </span>
                    </div>
                    {dismissed ? (
                      <button
                        type="button"
                        onClick={() => restore(a.id)}
                        className="min-h-[44px] shrink-0 rounded-[var(--radius-sm)] px-2 text-body-sm text-[var(--color-ink)] underline underline-offset-4 transition-colors hover:text-[var(--color-ink-deep)]"
                      >
                        Deshacer
                      </button>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </section>
        )}

        {/* Nota Premium — la proactividad base es gratis (estos avisos son
            tuyos); Premium suma anticipaciones ilimitadas y más adelantadas.
            Solo con el plan pago prendido: mientras no exista, no se nombra. */}
        {FEATURES.paidPlan ? (
          <footer
            className="flex items-center justify-center gap-2 pt-2 text-caption text-[var(--color-ink-soft)]"
            data-hero-reveal
          >
            {/* Punto decorativo en lugar de ícono inexistente */}
            <span
              aria-hidden
              className="h-1.5 w-1.5 shrink-0 rounded-full"
              style={{ backgroundColor: "var(--color-ink-faint)" }}
            />
            Premium suma anticipaciones ilimitadas.
          </footer>
        ) : null}
      </HeroReveal>
    </div>
  );
}
