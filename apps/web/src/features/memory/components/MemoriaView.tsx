"use client";

import { type MemoryLayer, MemoryLayerSchema } from "@ynara/shared-schemas";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { BREAKPOINTS } from "@/components/frame/breakpoints";
import { FrameSlot } from "@/components/frame/FrameSlot";
import { ITEM_PARAMS, memoryHref } from "@/components/frame/links";
import { CornerChips } from "@/components/kit/CornerChips";
import { FanCards } from "@/components/kit/FanCards";
import { Segmented } from "@/components/kit/Segmented";
import { StackCards } from "@/components/kit/StackCards";
import { RedPattern } from "@/components/kit/Textures";
import { useMe } from "@/features/profile/api";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import { cn } from "@/lib/cn";
import { useUserStore } from "@/stores/user";
import { useMemoryList } from "../api";
import {
  islands,
  type LayoutBox,
  type MemNode,
  memoryLinks,
  NET_MAX_NODES,
  neighbors,
  nodeKey,
  norm,
  toNodes,
} from "../net";
import {
  LAYER_NODE_CLASS,
  MEM_FILTERS,
  type MemFilter,
  nodeMeta,
  sensitiveLabel,
  sourceOf,
} from "../present";
import { MemoryNet } from "./MemoryNet";
import { MemorySheet, type SheetTarget } from "./MemorySheet";
import "../memory.css";

/** El tamaño de la red sigue a la composición (los mismos cortes que `.y-duo`). */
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

/** Cuánto espera, como mucho, a que se cierren las hojas para mover el foco. */
const FOCUS_WAIT_MS = 1500;

/**
 * Memoria del diseño nuevo (demo `views.js → memoriaView`): la red al frente,
 * sobre Noche profunda (en el celular como una banda; en el marco, el panel
 * entero). Al lado (desde 1006 px) la tarjeta del recuerdo elegido con lo que
 * se vincula; debajo, todos los recuerdos con un buscador. Tocar uno abre su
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
  const [now] = useState(() => new Date());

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
  const urlTarget = targetFrom(params);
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

  function open(key: string) {
    const node = byKey.get(key);
    if (!node) return;
    setPicked(key);
    replaceUrl(memoryHref(node.id, node.layer));
  }
  const close = () => replaceUrl("/memoria");

  // Después de olvidar, el foco va al buscador (lo que lo abrió ya no está). Se
  // espera a que se cierren la confirmación y la hoja, que devuelven el foco al salir.
  const searchRef = useRef<HTMLInputElement>(null);
  const focusTimer = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (focusTimer.current !== null) window.clearInterval(focusTimer.current);
    },
    [],
  );
  function focusSearchAfterDialogs() {
    const started = Date.now();
    if (focusTimer.current !== null) window.clearInterval(focusTimer.current);
    focusTimer.current = window.setInterval(() => {
      const dialogOpen = document.querySelector("dialog[open]");
      if (dialogOpen && Date.now() - started < FOCUS_WAIT_MS) return;
      if (focusTimer.current !== null) window.clearInterval(focusTimer.current);
      focusTimer.current = null;
      searchRef.current?.focus();
    }, 50);
  }

  const term = norm(search.trim());
  const listed = term ? shown.filter((n) => norm(n.text).includes(term)) : shown;
  const related = current
    ? neighbors(current.key, links)
        .filter((r) => visible.has(r.key))
        .slice(0, 5)
        .map((r) => ({ ...r, node: byKey.get(r.key) }))
    : [];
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
      target={target}
      fallback={fallback}
      now={now}
      onClose={close}
      onForgotten={focusSearchAfterDialogs}
    />
  );

  if (nodesQuery.isPending || nodesQuery.isError || all.length === 0) {
    return (
      <>
        <div className={cn("y-col y-mem-view", framed && "is-framed y-panel-noche")}>
          <FrameSlot name="corner">{null}</FrameSlot>
          <FrameSlot name="stack">{null}</FrameSlot>
          <FrameSlot name="fan">
            {/* Cuenta nueva: una carta que lo dice, como en Hoy y en Agenda. Mientras
                carga o si falló no se sabe si hay temas: el abanico va sin cartas. */}
            <FanCards
              title="Temas"
              action={chatAction}
              cards={
                nodesQuery.isPending || nodesQuery.isError
                  ? []
                  : [
                      {
                        id: "nada",
                        title: "Sin temas todavía",
                        sub: "Los armo con lo que me cuentes.",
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
            <div className="y-empty">
              <b>Todavía no hay nada acá</b>
              <span>
                Lo que me cuentes va a ir apareciendo, conectado por tema y por charla.
                {paused ? " Ahora tenés la memoria en pausa: la reactivás desde Vos." : ""}
              </span>
              <Link href="/chat" className="y-btn y-btn-primary y-mem-cta">
                Contarle algo a Ynara
              </Link>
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
          <StackCards
            memoryKey="mem-recientes"
            label="Lo más reciente"
            cards={all.slice(0, 3).map((n) => ({
              id: n.key,
              meta: nodeMeta(n, now),
              title: n.text,
              sub: sourceOf(n),
              onClick: () => open(n.key),
            }))}
          />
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
              },
            }))}
          />
        </FrameSlot>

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
              onSelect={setPicked}
              onOpen={open}
            />
          </section>

          {current ? (
            <article className="y-mem-card">
              <p className="y-mem-quote">«{current.text}»</p>
              <p className="y-small y-mem-meta">
                {nodeMeta(current, now)}
                {sensitiveLabel(current) ? ` · ${sensitiveLabel(current)}` : ""}
              </p>
              <p className="y-row-sub">{sourceOf(current)}</p>
              {related.length > 0 ? (
                <div className="y-mem-rel">
                  {related.map((r) =>
                    r.node ? (
                      <button
                        key={r.key}
                        type="button"
                        className="y-mem-rel-row"
                        onClick={() => setPicked(r.key)}
                      >
                        <i className="y-mem-branch" aria-hidden />
                        <span className="y-mem-why">{r.why}</span>
                        <span className="y-mem-rel-text">{r.node.text}</span>
                      </button>
                    ) : null,
                  )}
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
            <input
              ref={searchRef}
              type="search"
              className="y-mem-q"
              placeholder="Buscar en tus recuerdos"
              aria-label="Buscar en tus recuerdos"
              autoComplete="off"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
            {listed.length === 0 ? (
              <p className="y-row-sub" role="status">
                {term ? "No encontré nada con eso." : "No hay recuerdos de este tipo."}
              </p>
            ) : (
              <ul className="y-mem-list">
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
        </div>
      </div>
      {sheet}
    </>
  );
}
