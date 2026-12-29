"use client";

import { type MemoryLayer, MemoryLayerSchema } from "@ynara/shared-schemas";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { BREAKPOINTS } from "@/components/frame/breakpoints";
import { useFrameActions } from "@/components/frame/FrameContext";
import { FrameSlot } from "@/components/frame/FrameSlot";
import { ITEM_PARAMS, memoryHref } from "@/components/frame/links";
import { RailActions } from "@/components/frame/RailActions";
import { afterDialogs } from "@/components/kit/afterDialogs";
import { CornerChips } from "@/components/kit/CornerChips";
import { FanCards } from "@/components/kit/FanCards";
import { KitIcon } from "@/components/kit/KitIcon";
import { Segmented } from "@/components/kit/Segmented";
import { StackCards } from "@/components/kit/StackCards";
import { RedPattern } from "@/components/kit/Textures";
import { useMe } from "@/features/profile/api";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import { useReducedMotion } from "@/hooks/useReducedMotion";
import { cn } from "@/lib/cn";
import { useUserStore } from "@/stores/user";
import { useMemoryList } from "../api";
import {
  islands,
  type LayoutBox,
  type MemNode,
  matchKeys,
  memoryLinks,
  NET_MAX_NODES,
  neighborNodes,
  nodeKey,
  norm,
  toNodes,
} from "../net";
import {
  LAYER_NODE_CLASS,
  MEM_FILTERS,
  type MemFilter,
  nodeMeta,
  nodeWhen,
  sensitiveLabel,
} from "../present";
import { canFly, type Flight, flyToSheet } from "./flyToSheet";
import { MemoryNet, type NetFrame } from "./MemoryNet";
import { MemoryQuote } from "./MemoryQuote";
import { MAX_NEAR, MemorySheet, type SheetTarget } from "./MemorySheet";
import { isFewMemories, MemoryStarters } from "./MemoryStarters";
import "../memory.css";

/**
 * La caja de la red por composición (los mismos cortes que `.y-duo`), por si el
 * lienzo no se puede medir (los tests): en el navegador el dibujo se calcula para
 * el tamaño real (`MemoryNet`).
 */
const BOX_NARROW: LayoutBox = { width: 340, height: 340, rest: 64, push: 2400 };
const BOX_MID: LayoutBox = { width: 560, height: 400, rest: 96, push: 6400 };
const BOX_WIDE: LayoutBox = { width: 540, height: 500, rest: 104, push: 7600 };

type UrlTarget = { layer: MemoryLayer; param: string };

/** Lo que pide la URL (`/memoria?recuerdo=<id>&capa=<layer>`), si es válido. */
function targetFrom(params: URLSearchParams): UrlTarget | null {
  const param = params.get(ITEM_PARAMS.memory);
  const layer = MemoryLayerSchema.safeParse(params.get(ITEM_PARAMS.layer));
  return param && layer.success ? { layer: layer.data, param } : null;
}

/**
 * Cambia la URL sin ir al servidor (abrir y cerrar la hoja): Next sincroniza
 * `useSearchParams` con `history.replaceState`. Así nada del recuerdo pasa por
 * una navegación.
 */
function replaceUrl(url: string) {
  window.history.replaceState(null, "", url);
}

/** Cuánto después de cerrar se suelta la marca de «abierta desde la red» (la salida ya terminó). */
const VIA_RELEASE_MS = 1000;

/**
 * Memoria del diseño nuevo (demo `views.js → memoriaView`): la red al frente,
 * sobre Noche profunda (en el celular como una banda; en el marco, el panel
 * entero). Al lado (desde 1006 px) la tarjeta del recuerdo elegido con lo que
 * se vincula; debajo, todos los recuerdos. El buscador va en la barra de la red
 * y filtra las dos (la red y la lista). Tocar uno abre su
 * hoja, que también se abre desde `/memoria?recuerdo=&capa=` (la paleta, el
 * chat). Rincón: filtros. Pila: los recuerdos más recientes. Abanico: temas.
 */
// react-doctor-disable-next-line react-doctor/no-giant-component
export function MemoriaView() {
  const router = useRouter();
  const params = useSearchParams();
  const framed = useMediaQuery(BREAKPOINTS.framed);
  const duo = useMediaQuery(BREAKPOINTS.duo);
  const narrow = useMediaQuery(BREAKPOINTS.narrowSheet);
  const token = useUserStore((s) => s.token);
  const me = useMe({ enabled: Boolean(token) });
  const paused = me.data?.preferences?.memory_paused === true;
  // La lista cruda de core (`qk.memory.all()`, con charla, lo sensible y la
  // retención); acá se aplana a nodos. Olvidar, corregir y borrar todo la
  // invalidan desde core.
  const nodesQuery = useMemoryList();
  const [filter, setFilter] = useState<MemFilter>("all");
  const [search, setSearch] = useState("");
  const [picked, setPicked] = useState<string | null>(null);
  // Un pedido de llevar la vista de la red a unos puntos (un tema, lo buscado).
  const [frame, setFrame] = useState<NetFrame | null>(null);
  const frameCount = useRef(0);
  const [now] = useState(() => new Date());
  const reduced = useReducedMotion();
  // El recuerdo cuya hoja se abrió desde la red (la lleva la transición de vista).
  // Dura lo que esa hoja, salida incluida: si se soltara al cerrar, la hoja
  // repetiría su entrada en el cuadro antes de salir. Otra hoja (la paleta, un
  // enlace) no la hereda: `MemorySheet` la compara con lo que muestra.
  const [via, setVia] = useState<{ key: string } | null>(null);
  // La hoja que se abrió desde la red mientras la URL todavía no la trae.
  const [opening, setOpening] = useState<UrlTarget | null>(null);

  // Quién abrió la hoja, y si desde ella se pasó a otro recuerdo.
  const opener = useRef<HTMLElement | null>(null);
  const hopped = useRef(false);

  const all = useMemo(() => (nodesQuery.data ? toNodes(nodesQuery.data) : []), [nodesQuery.data]);
  const netNodes = useMemo(() => all.slice(0, NET_MAX_NODES), [all]);
  const links = useMemo(() => memoryLinks(netNodes), [netNodes]);
  const passes = (n: MemNode) => filter === "all" || n.layer === filter;
  const visible = useMemo(
    () => new Set(netNodes.filter((n) => filter === "all" || n.layer === filter).map((n) => n.key)),
    [netNodes, filter],
  );
  const box = narrow ? BOX_NARROW : duo ? BOX_WIDE : BOX_MID;
  const byKey = useMemo(() => new Map(all.map((n) => [n.key, n])), [all]);

  // El elegido: el último que tocaste si sigue a la vista; si no, el más nuevo.
  const shown = all.filter(passes);
  const selected =
    picked && byKey.has(picked) && passes(byKey.get(picked) as MemNode)
      ? picked
      : (shown[0]?.key ?? null);
  const current = selected ? byKey.get(selected) : undefined;

  // La URL lleva el UUID. Un enlace viejo de una costumbre puede traer su `key`:
  // se la reconoce para abrirla igual y la URL pasa al UUID enseguida (abajo).
  const fromUrl = targetFrom(params);
  // Cuando la URL ya trae lo que se abrió desde la red, manda ella.
  if (opening && fromUrl?.param === opening.param && fromUrl.layer === opening.layer) {
    setOpening(null);
  }
  const urlTarget = fromUrl ?? opening;
  const fallback = urlTarget
    ? (byKey.get(nodeKey(urlTarget.layer, urlTarget.param)) ??
      (urlTarget.layer === "procedural"
        ? all.find((n) => n.layer === "procedural" && n.ref === urlTarget.param)
        : undefined))
    : undefined;
  const legacyKey = Boolean(fallback && urlTarget && fallback.id !== urlTarget.param);
  const target: SheetTarget | null = urlTarget
    ? urlTarget.layer === "procedural"
      ? {
          layer: "procedural",
          id: fallback?.id ?? urlTarget.param,
          // El path de la API pide la `key`: sale de la lista, nunca de la URL.
          ref: fallback?.ref ?? null,
          missing: !fallback && nodesQuery.isSuccess,
        }
      : { layer: urlTarget.layer, id: urlTarget.param, ref: urlTarget.param, missing: false }
    : null;

  useEffect(() => {
    if (legacyKey && fallback) replaceUrl(memoryHref(fallback.id, fallback.layer));
  }, [legacyKey, fallback]);

  /**
   * Abre la hoja de un recuerdo. Desde la red, con el puntero (`from`), el punto
   * viaja a la hoja; desde la lista, la pila o el teclado, la hoja entra sola.
   */
  function open(key: string, from: Flight | null = null, pick = true) {
    const node = byKey.get(key);
    if (!node) return;
    // Lo que tenía el foco antes de la primera hoja: es adonde vuelve si se pasó de un
    // recuerdo a otro (la hoja nueva solo sabe devolverlo a la anterior, que ya no está).
    if (target) hopped.current = true;
    else opener.current = document.activeElement as HTMLElement | null;
    if (from === null || !canFly(reduced)) {
      setVia(null);
      if (pick) setPicked(key);
      replaceUrl(memoryHref(node.id, node.layer));
      return;
    }
    // La foto de llegada de la transición se toma con la hoja ya abierta, y la
    // URL tarda un render en llegar a `useSearchParams`: la hoja se abre ya
    // (`opening`, en el mismo cuadro) y la URL la alcanza después.
    flyToSheet(from, () => {
      flushSync(() => {
        setVia({ key });
        setPicked(key);
        setOpening({ layer: node.layer, param: node.id });
      });
      replaceUrl(memoryHref(node.id, node.layer));
    });
  }
  const close = () => {
    setOpening(null);
    if (hopped.current) {
      // Si quien abrió ya no está (o se llegó por un enlace), el buscador.
      const from = opener.current;
      focusAfterDialogs(() => (from?.isConnected ? from : searchRef.current));
    }
    hopped.current = false;
    opener.current = null;
    replaceUrl("/memoria");
    // Ya fuera la hoja, la marca se suelta (salvo que otra la haya reemplazado).
    const flown = via;
    if (flown) window.setTimeout(() => setVia((v) => (v === flown ? null : v)), VIA_RELEASE_MS);
  };

  // Después de olvidar, el foco va al buscador (lo que lo abrió ya no está). Se
  // espera a que se cierren la confirmación y la hoja, que devuelven el foco al salir.
  const searchRef = useRef<HTMLInputElement>(null);
  const cancelFocus = useRef<(() => void) | null>(null);
  useEffect(() => () => cancelFocus.current?.(), []);
  function focusAfterDialogs(to: () => HTMLElement | null) {
    cancelFocus.current?.();
    cancelFocus.current = afterDialogs(() => to()?.focus());
  }

  const term = norm(search.trim());
  const few = isFewMemories(all.length);
  const listed = term ? shown.filter((n) => norm(n.text).includes(term)) : shown;
  // Buscar también filtra la red: lo que no coincide baja, sin reordenar nada.
  const matches = useMemo(() => matchKeys(netNodes, search), [netNodes, search]);
  /** Lleva la vista de la red a esos recuerdos (con el resorte si fue un click). */
  function show(keys: readonly string[], animate: boolean) {
    frameCount.current += 1;
    setFrame({ keys, id: frameCount.current, animate });
  }
  /** Enter en el buscador: elige el primero que coincide y la red lo centra. */
  function pickFirstMatch() {
    const first = term ? listed.find((n) => visible.has(n.key)) : undefined;
    if (!first) return;
    setPicked(first.key);
    show([first.key], false);
  }
  const related = neighborNodes(current, links, byKey)
    .filter((r) => visible.has(r.node.key))
    .slice(0, 5);
  // La pila: lo más reciente salvo lo que ya está en la tarjeta (el elegido y sus
  // vinculados): un mismo dato, una vez.
  const inCard = new Set([selected, ...related.map((r) => r.node.key)]);
  const recent = all.filter((n) => !inCard.has(n.key)).slice(0, 3);
  const topics = useMemo(
    () =>
      islands(netNodes, links)
        .sort((p, q) => q.keys.length - p.keys.length)
        .slice(0, 4),
    [netNodes, links],
  );

  const head = (
    <header className="y-head y-mem-head">
      {paused ? <p className="y-note">En pausa: no guardo nada nuevo</p> : null}
      <h1 className="y-title">Lo que recuerdo de vos</h1>
    </header>
  );

  const chatAction = {
    label: "Contarle algo a Ynara",
    icon: "dialogo" as const,
    onClick: () => router.push("/chat"),
  };
  const sheet = (
    <MemorySheet
      near={neighborNodes(fallback, links, byKey).slice(0, MAX_NEAR)}
      onOpen={(key) => open(key, null, false)}
      target={target}
      viaKey={via?.key ?? null}
      fallback={fallback}
      now={now}
      onClose={close}
      onForgotten={() => focusAfterDialogs(() => searchRef.current)}
    />
  );

  // En el riel, en todos los estados (también mientras cargan los recuerdos, así no
  // parpadea): contarle algo para que lo guarde. Deja el comienzo en el campo global.
  const { fillField } = useFrameActions();
  const railActions = (
    <RailActions
      actions={[
        {
          id: "recordar",
          label: "Recordar algo",
          icon: "nuevo",
          onClick: () => fillField("Recordá que "),
        },
      ]}
    />
  );

  if (nodesQuery.isPending || nodesQuery.isError || all.length === 0) {
    return (
      <>
        <div className={cn("y-col y-mem-view", framed && "is-framed y-panel-noche")}>
          {railActions}
          <FrameSlot name="corner">{null}</FrameSlot>
          <FrameSlot name="stack">{null}</FrameSlot>
          <FrameSlot name="fan">
            {/* Cuenta nueva: una carta que lo dice, como en Hoy y en Agenda. Mientras
                carga o si falló no se sabe si hay temas: el abanico va sin cartas. Sin
                acción: vacía, la invitación a contar son los comienzos del panel. */}
            <FanCards
              title="Temas"
              cards={
                nodesQuery.isPending || nodesQuery.isError
                  ? []
                  : [
                      {
                        id: "nada",
                        title: "Sin temas todavía",
                        sub: paused ? "En pausa." : "Los armo con lo que me cuentes.",
                      },
                    ]
              }
            />
          </FrameSlot>
          {head}
          {nodesQuery.isPending ? (
            <p className="y-muted" aria-busy="true">
              Trayendo tus recuerdos…
            </p>
          ) : nodesQuery.isError ? (
            <div className="y-empty" role="alert">
              <b>No pude traer tus recuerdos</b>
              <span>Puede ser la conexión.</span>
              <button
                type="button"
                className="y-btn y-btn-ghost y-btn-sm y-mem-retry"
                onClick={() => nodesQuery.refetch()}
              >
                Reintentar
              </button>
            </div>
          ) : (
            <div className="y-mem-empty">
              <div className="y-empty">
                <b>Todavía no hay nada acá.</b>
                {/* En pausa, la línea de arriba del título ya lo dice: acá no se repite. */}
                {paused ? null : (
                  <span>
                    Lo que me contás en Productividad o en Memoria lo voy guardando, conectado por
                    tema y por charla.
                  </span>
                )}
              </div>
              {/* Algo concreto para contar, en vez de un botón al chat en blanco. En
                  pausa no se invita: no se guardaría. */}
              {paused ? null : <MemoryStarters lead="Para arrancar, contame:" />}
            </div>
          )}
        </div>
        {sheet}
      </>
    );
  }

  return (
    <>
      <div className={cn("y-mem-view", framed && "is-framed y-panel-noche")}>
        <FrameSlot name="corner">
          <CornerChips
            title="Mostrar"
            chips={MEM_FILTERS.map((f) => ({
              id: f.value,
              label: f.label,
              pressed: filter === f.value,
              onClick: () => setFilter(f.value),
            }))}
          />
        </FrameSlot>
        <FrameSlot name="stack">
          {recent.length > 0 ? (
            <StackCards
              memoryKey="mem-recientes"
              label="Lo más reciente"
              cards={recent.map((n) => ({
                id: n.key,
                meta: n.sensitive ? `${nodeMeta(n, now)} · Sensible` : nodeMeta(n, now),
                // En la franja de atrás, solo el cuándo: el título necesita el ancho.
                tabMeta: n.sensitive ? `Sensible · ${nodeWhen(n, now)}` : nodeWhen(n, now),
                // Sin bajada: «Un momento de una charla» repetía el «Momento» de arriba,
                // y así el título tiene un renglón más. De dónde salió está en la hoja.
                title: n.text,
                // Abre su hoja sin cambiar el elegido: la carta sigue en la pila y
                // el foco vuelve a ella al cerrar.
                onClick: () => open(n.key, null, false),
              }))}
            />
          ) : null}
        </FrameSlot>
        <FrameSlot name="fan">
          <FanCards
            title="Temas"
            action={chatAction}
            cards={topics.map((t) => ({
              id: t.name,
              title: t.name,
              sub: `${t.keys.length} recuerdos`,
              onClick: () => {
                setFilter("all");
                const first = all.find((n) => t.keys.includes(n.key));
                if (first) setPicked(first.key);
                // La isla del tema, al centro de la red.
                show(t.keys, true);
              },
            }))}
          />
        </FrameSlot>

        {railActions}

        <div className="y-duo y-mem-layout">
          {head}

          <section
            className={cn("y-mem-band", !framed && "y-surface-noche")}
            aria-label="Tu red de recuerdos"
          >
            {framed ? null : <RedPattern density="dispersa" className="y-mem-tex" />}
            {framed ? null : (
              <Segmented
                label="Mostrar por tipo"
                options={MEM_FILTERS}
                value={filter}
                onChange={setFilter}
                className="is-dark"
              />
            )}
            <MemoryNet
              nodes={netNodes}
              links={links}
              visible={visible}
              selected={selected}
              box={box}
              matches={matches}
              frame={frame}
              search={
                // Un solo buscador: filtra la red (lo que no coincide baja) y la lista de abajo.
                <span className="y-mem-q">
                  <KitIcon name="buscar" size={16} />
                  <input
                    ref={searchRef}
                    type="search"
                    placeholder="Buscar un recuerdo"
                    aria-label="Buscar un recuerdo"
                    autoComplete="off"
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") pickFirstMatch();
                    }}
                  />
                </span>
              }
              onSelect={setPicked}
              onOpen={open}
            />
          </section>

          {current ? (
            <article className="y-mem-card">
              <MemoryQuote key={current.key} text={current.text} />
              {/* Qué es, cuándo y si es sensible, en un renglón. De dónde salió va en
                  la hoja: acá repetía el tipo («Momento» y «Un momento de una charla»). */}
              <p className="y-small y-mem-meta">
                {nodeMeta(current, now)}
                {sensitiveLabel(current) ? ` · ${sensitiveLabel(current)}` : ""}
              </p>
              {related.length > 0 ? (
                <div className="y-mem-rel">
                  {related.map((r) => (
                    <button
                      key={r.node.key}
                      type="button"
                      className="y-mem-rel-row"
                      onClick={() => setPicked(r.node.key)}
                    >
                      <i className="y-mem-branch" aria-hidden />
                      <span className="y-mem-why">{r.why}</span>
                      <span className="y-mem-rel-text">{r.node.text}</span>
                    </button>
                  ))}
                </div>
              ) : null}
              <button
                type="button"
                className="y-link-btn"
                aria-haspopup="dialog"
                onClick={() => open(current.key)}
              >
                Corregir u olvidar
              </button>
            </article>
          ) : null}

          <section className="y-section y-mem-all" aria-labelledby="y-mem-all-t">
            <h2 id="y-mem-all-t" className="y-section-title">
              Todos tus recuerdos
            </h2>
            {listed.length === 0 ? (
              <p className="y-row-sub" role="status">
                {term ? "No encontré nada con eso." : "No hay recuerdos de este tipo."}
              </p>
            ) : (
              <ul className="y-mem-list" aria-labelledby="y-mem-all-t">
                {listed.map((n) => (
                  <li key={n.key}>
                    <button
                      type="button"
                      className="y-mem-row"
                      aria-haspopup="dialog"
                      aria-current={n.key === selected ? "true" : undefined}
                      onClick={() => open(n.key)}
                    >
                      <i
                        className={cn("y-mem-mark is-sm", LAYER_NODE_CLASS[n.layer])}
                        aria-hidden
                      />
                      <span className="y-mem-row-main">
                        <span className="y-mem-row-title">{n.text}</span>
                        <span className="y-row-sub">
                          {nodeMeta(n, now)}
                          {n.sensitive ? " · Sensible" : ""}
                        </span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {/* Casi vacía (lo que dejó la bienvenida y poco más): invita a contar más,
              debajo de la lista y fuera de ella (no son recuerdos). Buscando o en
              pausa, no. */}
          {few && !term && !paused ? (
            <div className="y-mem-more">
              <MemoryStarters lead="Para que te conozca más, contame:" />
            </div>
          ) : null}
        </div>
      </div>
      {sheet}
    </>
  );
}
