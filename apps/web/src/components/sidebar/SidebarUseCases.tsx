"use client";

import { MODE_BY_ID, type ModeId } from "@/components/ui/modes";
import { useStartChat } from "@/features/chat/useStartChat";
import { cn } from "@/lib/cn";
import { SIDEBAR_ROW, SIDEBAR_SLOT, sidebarRailHidden } from "./styles";

/**
 * Un caso de uso por modo, en el orden de los modos. El nombre es lo que la
 * persona viene a hacer, no el nombre del modo (ese lo dice el color del nodo).
 */
export const USE_CASES: readonly { mode: ModeId; label: string }[] = [
  { mode: "productividad", label: "Organizar mi día" },
  { mode: "estudio", label: "Entender un tema" },
  { mode: "bienestar", label: "Contar cómo vengo" },
  { mode: "vida", label: "Charlar un rato" },
  { mode: "memoria", label: "Retomar una charla" },
];

/**
 * Casos de uso de la barra lateral, entre los destinos y Recientes. Un clic
 * abre una conversación nueva en ese modo; el modo queda en esa sesión, no
 * cambia el modo activo de la app. Cada fila lleva un nodo de 6 px del color
 * del modo. En el riel no se ven (como Recientes) e `inert` las saca del foco y
 * del árbol accesible.
 */
export function SidebarUseCases({ rail }: { rail: boolean }) {
  const startChat = useStartChat();

  return (
    <ul
      aria-label="Empezar una conversación"
      inert={rail}
      aria-hidden={rail || undefined}
      className={cn("flex flex-col", sidebarRailHidden)}
    >
      {USE_CASES.map((useCase) => (
        <li key={useCase.mode}>
          <button
            type="button"
            onClick={() => startChat(useCase.mode)}
            className={cn(SIDEBAR_ROW, "w-full text-[var(--color-ink-soft)]")}
          >
            <span aria-hidden className={SIDEBAR_SLOT}>
              <span
                className="size-1.5 rounded-[var(--radius-pill)]"
                style={{ backgroundColor: MODE_BY_ID[useCase.mode].markVar }}
              />
            </span>
            <span className="min-w-0 truncate">{useCase.label}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}
