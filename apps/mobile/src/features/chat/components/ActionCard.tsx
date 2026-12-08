import type { Action } from "@ynara/shared-schemas";
import { View } from "react-native";
import { Text } from "@/components/ui/Text";

/**
 * Card de una acción ejecutada por el agente — `Action` del contrato (`name`
 * + `arguments` + `result`). Solo productividad/memoria (alias `agente`)
 * producen acciones; los del alias `conversacional` no (ver `AGENT_MODES` y
 * ADR-028).
 *
 * Sin emojis (regla del repo): el acento es el **diamante violeta** de marca
 * para memoria (símbolo de memoria del onboarding) y un dot azul para
 * calendar/reminder. `result.status === "not_wired"` = tool stub (todavía sin
 * cablear en el backend) → se marca como acción de ejemplo.
 */
/** Las tools que editan, borran o completan: su etiqueta y de dónde sale el detalle. */
const EDITS: Readonly<Record<string, { label: string; field: string; deleted?: boolean }>> = {
  "calendar.update_event": { label: "Evento cambiado", field: "title" },
  "calendar.delete_event": { label: "Evento borrado", field: "title", deleted: true },
  "task.complete_task": { label: "Tarea actualizada", field: "title" },
  "reminder.update": { label: "Recordatorio cambiado", field: "text" },
  "reminder.cancel": { label: "Recordatorio cancelado", field: "text", deleted: true },
};

function describe(action: Action): { label: string; detail?: string; memory: boolean } {
  const args = action.arguments;
  const str = (v: unknown) => (typeof v === "string" ? v : undefined);
  const edit = Object.hasOwn(EDITS, action.name) ? EDITS[action.name] : undefined;
  if (edit) {
    if ("error" in action.result) return { label: "No se pudo completar", memory: false };
    const row = edit.deleted ? action.result.deleted : action.result;
    const detail =
      typeof row === "object" && row !== null
        ? str((row as Record<string, unknown>)[edit.field])
        : undefined;
    return { label: edit.label, detail, memory: false };
  }
  if (action.name.startsWith("calendar")) {
    return { label: "Evento agendado", detail: str(args.title), memory: false };
  }
  if (action.name.startsWith("reminder")) {
    return { label: "Recordatorio", detail: str(args.title) ?? str(args.content), memory: false };
  }
  if (action.name.startsWith("memory")) {
    return { label: "Memoria guardada", detail: str(args.content), memory: true };
  }
  return { label: action.name, memory: false };
}

export function ActionCard({ action }: { action: Action }) {
  const { label, detail, memory } = describe(action);
  const notWired = action.result.status === "not_wired";

  return (
    <View className="flex-row items-start gap-3 rounded-md border border-border bg-bg-soft px-3 py-2.5">
      {memory ? (
        <View className="mt-1 h-2.5 w-2.5 rotate-45 rounded-[2px] bg-violeta" />
      ) : (
        <View className="mt-1 h-2.5 w-2.5 rounded-pill bg-azul" />
      )}
      <View className="flex-1 gap-0.5">
        <Text className="text-body-sm font-body-semibold text-ink">{label}</Text>
        {detail ? <Text className="text-body-sm text-ink-soft">{detail}</Text> : null}
        {notWired ? (
          <Text className="text-caption text-ink-muted">Acción de ejemplo (sin conectar)</Text>
        ) : null}
      </View>
    </View>
  );
}
