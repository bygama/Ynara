"use client";

import {
  type CSSProperties,
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { useReducedMotion } from "@/hooks/useReducedMotion";
import { cn } from "@/lib/cn";

export type ToastAction = { label: string; run: () => void };
export type ToastOptions = {
  /** Una acción en el aviso («Deshacer»): el aviso dura más y muestra su filete de tiempo. */
  action?: ToastAction;
  /** `error` se anuncia de inmediato (`role="alert"`). */
  variant?: "info" | "error";
  /**
   * Se llama una sola vez cuando el aviso deja de ofrecer su acción sin que nadie
   * la tocara: al vencer su tiempo (el reloj se pausa con el puntero encima, así
   * que no corre mientras está pausado) o cuando un cuarto aviso lo saca de la
   * pila. En los dos casos ya no se puede deshacer.
   *
   * NO se llama al tocar la acción, al cerrarlo con `close()` (quien cierra
   * decide), al desmontarse el `ToastProvider` ni fuera de él: quien dependa de
   * esto (un borrado diferido, por ejemplo) necesita su propio camino para esos
   * casos (salir de la pantalla, `pagehide`).
   */
  onExpire?: () => void;
};
export type ToastHandle = { close: () => void };
type ShowToast = (text: string, options?: ToastOptions) => ToastHandle;

type Item = {
  id: number;
  text: string;
  action?: ToastAction;
  variant: "info" | "error";
  onExpire?: () => void;
  life: number;
  out: boolean;
};

/** Cuántos avisos se ven a la vez; el cuarto saca al más viejo. */
export const TOAST_STACK = 3;
/** Vida de un aviso: con acción, más (hay que llegar a tocar «Deshacer»). */
export const TOAST_LIFE_MS = 3200;
export const TOAST_ACTION_LIFE_MS = 6000;
/** Lo que dura la salida antes de desmontarse. */
const EXIT_MS = 220;

const ToastContext = createContext<ShowToast | null>(null);

/**
 * Avisos del diseño nuevo. `toast("Listo, agendado.", { action: { label:
 * "Deshacer", run } })` devuelve `{ close }`. Fuera del `ToastProvider` (la app de
 * siempre) no hace nada.
 */
export function useToast(): ShowToast {
  const show = useContext(ToastContext);
  return show ?? noop;
}
const noop: ShowToast = () => ({ close: () => {} });

/** El `<dialog>` abierto de más arriba (la capa superior), o `null`. */
function topDialog(): HTMLDialogElement | null {
  const open = document.querySelectorAll<HTMLDialogElement>("dialog[open]:not(.is-leaving)");
  return open.length ? (open[open.length - 1] ?? null) : null;
}

/**
 * Avisos apilados (demo `ui.js → toast`): entran con el resorte rápido desde
 * abajo, se apilan hasta tres (los de atrás, más chicos y `inert`) y, con
 * deshacer, un filete de tiempo se consume y se pausa con el puntero. Con una hoja
 * abierta se dibujan adentro de ella, para no quedar debajo de la capa superior.
 */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<Item[]>([]);
  const [host, setHost] = useState<HTMLElement | null>(null);
  const reduced = useReducedMotion();
  const reducedRef = useRef(reduced);
  reducedRef.current = reduced;
  const seq = useRef(0);
  const itemsRef = useRef(items);
  itemsRef.current = items;
  // Los avisos que ya se cerraron (por lo que sea). Es la única puerta: el reloj,
  // la acción y `close()` pasan por acá, así un vencimiento y un toque en
  // «Deshacer» que caen antes de que React pinte no corren los dos. Los ids no se
  // reusan y no se sacan de acá: uno sacado al desmontar reabriría la puerta.
  const settled = useRef(new Set<number>());
  // Un solo mecanismo de anuncio: dos regiones vivas fijas (cortés para la
  // información, inmediata para los errores) con el texto del aviso recién
  // llegado. Los avisos dibujados no llevan rol propio.
  const [announce, setAnnounce] = useState<{
    info?: { id: number; text: string };
    error?: { id: number; text: string };
  }>({});

  // Sigue a la capa superior: si se abre o se cierra una hoja, el contenedor se muda.
  useEffect(() => {
    const update = () => setHost(topDialog() ?? document.body);
    update();
    // Solo el atributo `open` de los diálogos (abrir o cerrar una hoja).
    const observer = new MutationObserver((records) => {
      if (records.some((r) => r.target instanceof HTMLDialogElement)) update();
    });
    observer.observe(document.body, { subtree: true, attributes: true, attributeFilter: ["open"] });
    return () => observer.disconnect();
  }, []);

  const close = useCallback((id: number) => {
    if (settled.current.has(id)) return;
    settled.current.add(id);
    setItems((list) => list.map((t) => (t.id === id ? { ...t, out: true } : t)));
    setAnnounce((a) => ({
      info: a.info?.id === id ? undefined : a.info,
      error: a.error?.id === id ? undefined : a.error,
    }));
    window.setTimeout(
      () => setItems((list) => list.filter((t) => t.id !== id)),
      reducedRef.current ? 0 : EXIT_MS,
    );
  }, []);

  /**
   * Venció el reloj o lo desalojó un aviso nuevo: cierra y, si nadie lo cerró
   * antes, avisa con `onExpire` (una vez: la puerta es `settled`).
   */
  const expire = useCallback(
    (id: number) => {
      if (settled.current.has(id)) return;
      const item = itemsRef.current.find((t) => t.id === id);
      close(id);
      item?.onExpire?.();
    },
    [close],
  );

  /** Tocaron la acción: corre y cierra, salvo que el aviso ya se haya cerrado. */
  const runAction = useCallback(
    (id: number) => {
      if (settled.current.has(id)) return;
      const item = itemsRef.current.find((t) => t.id === id);
      close(id);
      item?.action?.run();
    },
    [close],
  );

  const show = useCallback<ShowToast>(
    (text, options = {}) => {
      seq.current += 1;
      const id = seq.current;
      const item: Item = {
        id,
        text,
        action: options.action,
        variant: options.variant ?? "info",
        onExpire: options.onExpire,
        life: options.action ? TOAST_ACTION_LIFE_MS : TOAST_LIFE_MS,
        out: false,
      };
      // El que queda cuarto en la pila sale. Para quien lo mostró es lo mismo que
      // vencer (ya no se puede deshacer): pasa por `expire`.
      const liveNow = itemsRef.current.filter((t) => !t.out);
      for (const t of liveNow.slice(0, Math.max(0, liveNow.length - (TOAST_STACK - 1)))) {
        expire(t.id);
      }
      setItems((list) => [...list, item]);
      setAnnounce((a) =>
        item.variant === "error" ? { ...a, error: { id, text } } : { ...a, info: { id, text } },
      );
      return { close: () => close(id) };
    },
    [close, expire],
  );

  const live = items.filter((t) => !t.out);

  return (
    <ToastContext.Provider value={show}>
      {children}
      {host
        ? createPortal(
            <>
              <p className="sr-only" role="status">
                {announce.info?.text ?? ""}
              </p>
              <p className="sr-only" role="alert">
                {announce.error?.text ?? ""}
              </p>
              <div className="y-toasts">
                {items.map((item) => {
                  const k = item.out ? 0 : live.length - 1 - live.indexOf(item);
                  return (
                    <ToastView
                      key={item.id}
                      item={item}
                      k={k}
                      onAction={() => runAction(item.id)}
                      onExpire={() => expire(item.id)}
                    />
                  );
                })}
              </div>
            </>,
            host,
          )
        : null}
    </ToastContext.Provider>
  );
}

function ToastView({
  item,
  k,
  onAction,
  onExpire,
}: {
  item: Item;
  k: number;
  onAction: () => void;
  onExpire: () => void;
}) {
  const [held, setHeld] = useState(false);
  const left = useRef(item.life);
  const since = useRef(0);
  const onExpireRef = useRef(onExpire);
  onExpireRef.current = onExpire;

  // El reloj corre mientras el puntero no está encima; al pasarlo, se detiene.
  useEffect(() => {
    if (held || item.out) return;
    since.current = Date.now();
    const timer = window.setTimeout(() => onExpireRef.current(), left.current);
    return () => {
      window.clearTimeout(timer);
      left.current = Math.max(600, left.current - (Date.now() - since.current));
    };
  }, [held, item.out]);

  const isError = item.variant === "error";
  return (
    <div
      data-variant={item.variant}
      // Los de atrás y el que sale (en su animación de salida) no se tocan.
      inert={k > 0 || item.out}
      className={cn("y-toast", item.out && "is-out", held && "is-held", isError && "is-error")}
      style={{ "--k": k, "--life": `${item.life}ms` } as CSSProperties}
      onPointerEnter={() => setHeld(true)}
      onPointerLeave={() => setHeld(false)}
    >
      <span>{item.text}</span>
      {item.action ? (
        <button type="button" onClick={onAction}>
          {item.action.label}
        </button>
      ) : null}
      {item.action ? <i className="y-toast-life" aria-hidden /> : null}
    </div>
  );
}
