"use client";

import { Fragment } from "react";
import { useIsApple } from "@/components/sidebar/useSidebarShortcuts";
import { Sheet } from "@/components/ui/Sheet";
import { keyCaps, SHORTCUT_GROUPS, type ShortcutEntry, spokenKeys } from "../shortcuts";

/**
 * La hoja «Atajos de teclado»: cada acción a la izquierda y sus teclas a la
 * derecha, en dos grupos. Se abre con «?» fuera de un campo o con ⌘/ (Ctrl+/)
 * y aparece sin animar, porque la abre el teclado. Las teclas se dibujan según
 * la plataforma (⌘ en Apple, Ctrl en el resto) y el lector las oye con nombre.
 */
export function ShortcutsSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Sheet open={open} onClose={onClose} title="Atajos de teclado" instant>
      <div className="flex flex-col gap-6">
        {SHORTCUT_GROUPS.map((group) => (
          <section key={group.title} aria-label={group.title} className="flex flex-col gap-2">
            <h3 className="text-body-sm text-[var(--color-ink-soft)]">{group.title}</h3>
            <dl className="flex flex-col">
              {group.shortcuts.map((shortcut) => (
                <ShortcutRow key={shortcut.action} shortcut={shortcut} />
              ))}
            </dl>
          </section>
        ))}
      </div>
    </Sheet>
  );
}

function ShortcutRow({ shortcut }: { shortcut: ShortcutEntry }) {
  const apple = useIsApple();
  return (
    <div className="flex min-h-11 items-center justify-between gap-4 border-b border-[var(--color-border)] py-2 last:border-b-0">
      <dt className="min-w-0 text-body text-[var(--color-ink)]">{shortcut.action}</dt>
      <dd className="flex shrink-0 items-center gap-2">
        {/* `gap-4`: dos combinaciones se leen como dos, no como un acorde. */}
        <span aria-hidden className="flex items-center gap-4">
          {shortcut.combos.map((combo, index) => (
            <Fragment key={combo.join("+")}>
              {index > 0 ? (
                <span className="text-body-sm text-[var(--color-ink-soft)]">o</span>
              ) : null}
              <span className="flex items-center gap-1">
                {keyCaps(combo, apple).map((cap) => (
                  <kbd
                    key={cap}
                    className="inline-flex h-6 min-w-6 items-center justify-center rounded-[var(--radius-sm)] bg-[var(--color-bg-soft)] px-2 font-[inherit] text-body-sm text-[var(--color-ink-soft)]"
                  >
                    {cap}
                  </kbd>
                ))}
              </span>
            </Fragment>
          ))}
        </span>
        <span className="sr-only">
          {shortcut.combos.map((combo) => spokenKeys(combo, apple)).join(" o ")}
        </span>
      </dd>
    </div>
  );
}
