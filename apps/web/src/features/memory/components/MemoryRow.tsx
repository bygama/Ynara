import { ActionMenu, type MenuEntry } from "@/components/kit/Menu";
import { cn } from "@/lib/cn";
import type { MemNode } from "../net";
import { LAYER_NODE_CLASS, nodeMeta } from "../present";

/** Lo que se puede hacer con un recuerdo desde su fila: lo mismo que ofrece su hoja. */
export type RowActions = {
  onOpen: (key: string) => void;
  onTalk: (node: MemNode) => void;
  onEdit: (key: string) => void;
  onForget: (node: MemNode) => void;
};

type Props = RowActions & {
  node: MemNode;
  selected: boolean;
  now: Date;
};

/** Un recuerdo en la lista. Tocarlo abre su hoja; el clic derecho o apretar largo, sus acciones. */
export function MemoryRow({ node, selected, now, onOpen, onTalk, onEdit, onForget }: Props) {
  const items: MenuEntry[] = [
    { label: "Ver", icon: "ojo", onSelect: () => onOpen(node.key) },
    ...(node.sensitive
      ? []
      : [{ label: "Charlar", icon: "dialogo" as const, onSelect: () => onTalk(node) }]),
    ...(node.editable === null
      ? []
      : [{ label: "Corregir", icon: "editar" as const, onSelect: () => onEdit(node.key) }]),
    "separator",
    { label: "Olvidar", icon: "borrar", danger: true, onSelect: () => onForget(node) },
  ];
  return (
    <ActionMenu label="Acciones del recuerdo" items={items}>
      <button
        type="button"
        className="y-mem-row"
        aria-haspopup="dialog"
        aria-current={selected ? "true" : undefined}
        onClick={() => onOpen(node.key)}
      >
        <i className={cn("y-mem-mark is-sm", LAYER_NODE_CLASS[node.layer])} aria-hidden />
        <span className="y-mem-row-main">
          <span className="y-mem-row-title">{node.text}</span>
          <span className="y-row-sub">
            {nodeMeta(node, now)}
            {node.sensitive ? " · Sensible" : ""}
          </span>
        </span>
      </button>
    </ActionMenu>
  );
}
