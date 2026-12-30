import type {
  EpisodicMemoryOut,
  MemoryList,
  MemoryRef,
  MemorySearchHit,
  MemorySearchResponse,
  MemoryWipeConfirm,
  ProceduralMemoryOut,
  SemanticMemoryOut,
} from "@ynara/shared-schemas";
import { MemoryWipeConfirmSchema } from "@ynara/shared-schemas";
import { HttpResponse, http } from "msw";
import { env } from "@/lib/env";
import { accountMockSeed } from "@/lib/mockAccount";

/**
 * Handlers MSW + fixtures de la memoria.
 *
 * SHAPES espejan el contrato REAL de `/v1/memory` (`apps/backend/docs/ENDPOINTS.md`,
 * `app/schemas/memory.py`); el mock solo permite construir la UI sin levantar
 * Postgres. Al apuntar al backend real (apagar el
 * toggle de mocks) la UI no cambia.
 *
 * Las fechas se generan relativas a `now` para que el timeline muestre buckets
 * vivos (Hoy / Esta semana / …) en cualquier momento que se abra la demo.
 */

const apiUrl = (path: string) => `${env.NEXT_PUBLIC_API_URL}${path}`;

// UUIDs estables: el detalle (`/v1/memory/{layer}/{ref}`) los reusa para
// resolver una entrada puntual. No cambiar sin actualizar los links de prueba.
const USER_ID = "0193f000-0000-7000-8000-000000000001";
const MEMORY_IDS = {
  semTesis: "0193f001-0000-7000-8000-000000000001",
  semJerga: "0193f001-0000-7000-8000-000000000002",
  semObjetivo: "0193f001-0000-7000-8000-000000000003",
  epiBrief: "0193f002-0000-7000-8000-000000000001",
  epiKickoff: "0193f002-0000-7000-8000-000000000002",
  sessBrief: "0193f0aa-0000-7000-8000-000000000001",
  sessKickoff: "0193f0aa-0000-7000-8000-000000000002",
  sessEstudio: "0193f0aa-0000-7000-8000-000000000003",
  sessDescanso: "0193f0aa-0000-7000-8000-000000000004",
  sessGente: "0193f0aa-0000-7000-8000-000000000005",
  sessPlanes: "0193f0aa-0000-7000-8000-000000000006",
  sessSalud: "0193f0aa-0000-7000-8000-000000000007",
} as const;

/** UUID sintético de un recuerdo de relleno: `capa` 1 hecho, 2 momento, 3 costumbre. */
const extraId = (capa: 1 | 2 | 3, n: number) =>
  `0193f00${capa}-0000-7000-8000-0000000001${String(n).padStart(2, "0")}`;

/**
 * Recuerdos sintéticos de relleno, para que la red de Memoria tenga varios temas
 * y charlas compartidas (los vínculos se derivan en el cliente, `net.ts`). Van
 * siempre al final de cada capa: los tests y el e2e dependen de los primeros
 * ítems y de sus ids. Ninguno es más nuevo que el hecho de la tesis.
 */
const EXTRA_FACTS: readonly (readonly [string, string | null, number])[] = [
  ["Rendís mejor estudiando a la mañana, antes de las once.", MEMORY_IDS.sessEstudio, 1],
  ["El parcial de Estadística es el jueves 18.", MEMORY_IDS.sessEstudio, 2],
  ["Tu directora de tesis es Laura y se reúnen los martes.", null, 9],
  ["Trabajás en la agencia tres días por semana, de lunes a miércoles.", MEMORY_IDS.sessBrief, 5],
  ["Preferís las reuniones cortas, de media hora como mucho.", null, 12],
  ["Dormís mejor cuando dejás el celular fuera del cuarto.", MEMORY_IDS.sessDescanso, 3],
  ["Después de las diez de la noche no querés pantallas.", MEMORY_IDS.sessDescanso, 3],
  ["Tu hermana Caro cumple años el 9 de enero.", MEMORY_IDS.sessGente, 7],
  ["Jugás al fútbol los jueves con los del barrio.", MEMORY_IDS.sessGente, 7],
  ["Querés viajar a Bariloche en febrero.", MEMORY_IDS.sessPlanes, 10],
  ["Vas al gimnasio lunes, miércoles y viernes.", MEMORY_IDS.sessSalud, 6],
  ["Estás leyendo un libro de ajedrez para principiantes.", MEMORY_IDS.sessPlanes, 10],
];

/**
 * Momentos de relleno: resumen, charla, hace cuántos días, si es sensible y,
 * opcional, los `topics` tal como los arma el backend (los dos últimos copian la
 * forma real: un resumen largo en tercera persona y `topics` con `modo`, `tono` y
 * la lista de `temas`).
 */
const EXTRA_MOMENTS: readonly (readonly [
  string,
  string,
  number,
  boolean,
  Record<string, unknown>?,
])[] = [
  [
    "Repasaron los temas del parcial y armaste un plan de estudio de cuatro días.",
    MEMORY_IDS.sessEstudio,
    1,
    false,
  ],
  [
    "Contaste que venís durmiendo poco desde que empezó el cuatrimestre.",
    MEMORY_IDS.sessDescanso,
    3,
    false,
  ],
  [
    "Hablaron de la ansiedad antes de rendir. Te sirvió respirar y caminar un rato.",
    MEMORY_IDS.sessEstudio,
    2,
    true,
  ],
  ["Saliste con otro ánimo de la sesión de terapia del miércoles.", MEMORY_IDS.sessSalud, 6, true],
  ["Organizaron el cumple de Caro: vos llevás la torta.", MEMORY_IDS.sessGente, 7, false],
  [
    "Planearon el viaje a Bariloche: pasajes en enero, cinco noches.",
    MEMORY_IDS.sessPlanes,
    10,
    false,
  ],
  [
    "Definieron con el equipo la entrega del sitio de Õmi para el 20.",
    MEMORY_IDS.sessBrief,
    4,
    false,
  ],
  ["Volviste a correr: tres kilómetros sin parar.", MEMORY_IDS.sessSalud, 6, false],
  [
    "Le contaste a tu amigo Nico lo de la tesis y se ofreció a leerla.",
    MEMORY_IDS.sessGente,
    8,
    false,
  ],
  ["Quedaste en ver una película con Sofi el finde.", MEMORY_IDS.sessPlanes, 11, false],
  [
    "El usuario contó que viene con poca energía y que le cuesta arrancar a la mañana. El asistente lo escuchó con calma, le agradeció la confianza y le preguntó desde cuándo se siente así. Quedaron en retomarlo en otra charla, sin apurar nada.",
    MEMORY_IDS.sessSalud,
    1,
    true,
    {
      modo: "bienestar",
      tono: "vulnerable",
      temas: ["ánimo bajo", "búsqueda de compañía"],
    },
  ],
  [
    "El usuario repasó con el asistente las mejoras que quiere para la app: que el modo voz se sienta más vivo, que el diamante transmita mejor que es Ynara y que la versión web funcione bien en el celular de los que no tienen Android. También comentó que la está probando con un equipo de la facultad y que el feedback fue bueno, aunque pidieron menos texto en las pantallas. El asistente resumió los puntos y ofreció guardarlos como tareas para la semana, sin que el usuario respondiera todavía.",
    MEMORY_IDS.sessBrief,
    1,
    false,
    {
      modo: "productividad",
      tono: "entusiasta",
      temas: ["mejoras de la app", "modo voz", "pruebas con usuarios"],
    },
  ],
];

const EXTRA_HABITS: readonly (readonly [string, Record<string, unknown>, number])[] = [
  ["descanso_sin_pantallas", { desde: "22 hs" }, 3],
  ["estudio_por_bloques", { bloque: "50 minutos", pausa: "10 minutos" }, 2],
  ["resumen_de_reuniones", { formato: "tres puntos" }, 8],
  ["recordar_cumples", { aviso: "una semana antes" }, 14],
];

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

/** ISO a `now` menos un offset en días/horas. */
function ago(now: Date, { days = 0, hours = 0 }: { days?: number; hours?: number }): string {
  return new Date(now.getTime() - days * DAY_MS - hours * HOUR_MS).toISOString();
}

/** Dataset de demostración de las 3 capas, fechado relativo a `now`. */
export function buildMemoryList(now: Date): MemoryList {
  const semantic: SemanticMemoryOut[] = [
    {
      id: MEMORY_IDS.semTesis,
      user_id: USER_ID,
      content: "Decidiste arrancar la tesis por el capítulo 3 antes que el 2.",
      importance: 80,
      source_session_id: MEMORY_IDS.sessKickoff,
      created_at: ago(now, { hours: 2 }),
      updated_at: ago(now, { hours: 2 }),
    },
    {
      id: MEMORY_IDS.semJerga,
      user_id: USER_ID,
      content: "Preferís que te evite la jerga técnica cuando hablás del cliente Õmi.",
      importance: 65,
      source_session_id: MEMORY_IDS.sessBrief,
      created_at: ago(now, { days: 4 }),
      updated_at: ago(now, { days: 4 }),
    },
    {
      id: MEMORY_IDS.semObjetivo,
      user_id: USER_ID,
      content: "Tu objetivo de este trimestre es cerrar el marco teórico de la tesis.",
      importance: 70,
      source_session_id: null,
      created_at: ago(now, { days: 20 }),
      updated_at: ago(now, { days: 20 }),
    },
    ...EXTRA_FACTS.map(([content, session, days], i) => ({
      id: extraId(1, i + 1),
      user_id: USER_ID,
      content,
      importance: 50,
      source_session_id: session,
      created_at: ago(now, { days, hours: i }),
      updated_at: ago(now, { days, hours: i }),
    })),
  ];

  const episodic: EpisodicMemoryOut[] = [
    {
      id: MEMORY_IDS.epiBrief,
      user_id: USER_ID,
      session_id: MEMORY_IDS.sessBrief,
      summary:
        "Charlaron sobre cómo encarar el brief de Õmi. Quedaste en mover la entrega una semana.",
      is_sensitive: false,
      retention_days: 365,
      occurred_at: ago(now, { days: 1 }),
      topics: { proyecto: "omi", tipo: "decisión" },
      created_at: ago(now, { days: 1 }),
      updated_at: ago(now, { days: 1 }),
    },
    {
      id: MEMORY_IDS.epiKickoff,
      user_id: USER_ID,
      session_id: MEMORY_IDS.sessKickoff,
      summary: "Repasaste el kickoff del proyecto y anotaste las dudas para la reunión del lunes.",
      is_sensitive: false,
      retention_days: 365,
      occurred_at: ago(now, { days: 6 }),
      topics: { proyecto: "tesis", tipo: "repaso" },
      created_at: ago(now, { days: 6 }),
      updated_at: ago(now, { days: 6 }),
    },
    ...EXTRA_MOMENTS.map(([summary, session, days, sensitive, topics = {}], i) => ({
      id: extraId(2, i + 1),
      user_id: USER_ID,
      session_id: session,
      summary,
      is_sensitive: sensitive,
      retention_days: sensitive ? 30 : 365,
      occurred_at: ago(now, { days, hours: i + 1 }),
      topics,
      created_at: ago(now, { days, hours: i + 1 }),
      updated_at: ago(now, { days, hours: i + 1 }),
    })),
  ];

  const procedural: ProceduralMemoryOut[] = [
    {
      id: "0193f003-0000-7000-8000-000000000001",
      user_id: USER_ID,
      key: "foco_horario",
      value: { preferencia: "mañana", confirmado_dias: 3 },
      confidence: 0.86,
      last_reinforced_at: ago(now, { days: 3 }),
      stale: false,
      created_at: ago(now, { days: 30 }),
      updated_at: ago(now, { days: 3 }),
    },
    {
      id: "0193f003-0000-7000-8000-000000000002",
      user_id: USER_ID,
      key: "tono_cliente_omi",
      value: { evitar: "jerga técnica", preferir: "lenguaje llano" },
      confidence: 0.62,
      last_reinforced_at: ago(now, { days: 45 }),
      stale: true,
      created_at: ago(now, { days: 60 }),
      updated_at: ago(now, { days: 45 }),
    },
    ...EXTRA_HABITS.map(([key, value, days], i) => ({
      id: extraId(3, i + 1),
      user_id: USER_ID,
      key,
      value,
      confidence: 0.7,
      last_reinforced_at: ago(now, { days, hours: i + 2 }),
      stale: false,
      created_at: ago(now, { days: days + 20 }),
      updated_at: ago(now, { days, hours: i + 2 }),
    })),
  ];

  return {
    semantic: { items: semantic, total: semantic.length },
    episodic: { items: episodic, total: episodic.length },
    procedural: { items: procedural, total: procedural.length },
  };
}

const VALID_LAYERS = new Set(["semantic", "episodic", "procedural"]);

/**
 * Store mutable del mock. Se materializa una vez (fechado al primer acceso, así
 * el timeline no "salta" entre requests) y PATCH/DELETE lo mutan in-place, para
 * que la demo sea coherente: editar y volver muestra el cambio, borrar lo saca
 * de la lista. En el backend real esto vive en Postgres; un full reload resetea
 * el mock. NO persiste fuera de la sesión.
 */
/**
 * Lo que deja la bienvenida (`onboarding_seed.py`): un hecho por cada respuesta de
 * «sobre vos», sin charla de origen. Es la memoria de una cuenta casi vacía.
 */
export function buildOnboardingMemoryList(now: Date): MemoryList {
  const fact = (n: number, content: string): SemanticMemoryOut => ({
    id: `0193f00${n}-0000-7000-8000-0000000000b${n}`,
    user_id: USER_ID,
    content,
    importance: 50,
    source_session_id: null,
    created_at: ago(now, { hours: n }),
    updated_at: ago(now, { hours: n }),
  });
  const semantic = [
    fact(1, "Estudiás Diseño en la facu."),
    fact(2, "Trabajás medio día en un estudio."),
    fact(3, "Querés ordenar mejor tus semanas."),
  ];
  return {
    semantic: { items: semantic, total: semantic.length },
    episodic: { items: [], total: 0 },
    procedural: { items: [], total: 0 },
  };
}

/**
 * Una memoria que no entra en la primera página: la de siempre más `facts` hechos y
 * `habits` costumbres viejos, cada uno con un texto propio («Dato viejo número 7.»).
 */
export function buildFullMemoryList(
  now: Date,
  { facts = 120, habits = 0 }: { facts?: number; habits?: number } = {},
): MemoryList {
  const list = buildMemoryList(now);
  const id = (layer: 1 | 3, n: number) =>
    `0193f00${layer}-0000-7000-9000-${String(n).padStart(12, "0")}`;
  for (let n = 1; n <= facts; n++) {
    const at = ago(now, { days: 30 + n });
    list.semantic.items.push({
      id: id(1, n),
      user_id: USER_ID,
      content: `Dato viejo número ${n}.`,
      importance: 50,
      source_session_id: null,
      created_at: at,
      updated_at: at,
    });
  }
  for (let n = 1; n <= habits; n++) {
    const at = ago(now, { days: 30 + n });
    list.procedural.items.push({
      id: id(3, n),
      user_id: USER_ID,
      // El backend ordena las costumbres por `key`: estas van después de las de siempre.
      key: `zz_costumbre_${String(n).padStart(3, "0")}`,
      value: { valor: `vieja ${n}` },
      confidence: 0.7,
      last_reinforced_at: at,
      stale: false,
      created_at: at,
      updated_at: at,
    });
  }
  list.semantic.total = list.semantic.items.length;
  list.procedural.total = list.procedural.items.length;
  return list;
}

/** La memoria de la cuenta que simula el mock (`lib/mockAccount.ts`). */
function seededMemoryList(now: Date): MemoryList {
  const account = accountMockSeed();
  if (account === "nueva") {
    return {
      semantic: { items: [], total: 0 },
      episodic: { items: [], total: 0 },
      procedural: { items: [], total: 0 },
    };
  }
  if (account === "llena") return buildFullMemoryList(now);
  return account === "casi-vacia" ? buildOnboardingMemoryList(now) : buildMemoryList(now);
}

let store: MemoryList | null = null;
function getStore(): MemoryList {
  if (store === null) store = seededMemoryList(new Date());
  return store;
}

/** Vuelve la memoria al estado inicial (tests que no dependen del orden). */
export function resetMemoryMocks(): void {
  store = null;
}

/** Busca un ítem por capa + referencia (UUID en sem/epi, `key` en procedural). */
function findMemoryItem(layer: string, ref: string) {
  const list = getStore();
  if (layer === "semantic") return list.semantic.items.find((i) => i.id === ref);
  if (layer === "episodic") return list.episodic.items.find((i) => i.id === ref);
  if (layer === "procedural") return list.procedural.items.find((i) => i.key === ref);
  return undefined;
}

/**
 * Los recuerdos que el mock de chat dice haber tenido a mano en un turno
 * (`memory_refs` del `done`): un hecho y una costumbre del store, solo capa y
 * referencia. El texto se pide aparte (`GET /v1/memory/{layer}/{ref}`).
 */
export function sampleMemoryRefs(): MemoryRef[] {
  const list = getStore();
  const refs: MemoryRef[] = [];
  const fact = list.semantic.items[0];
  const habit = list.procedural.items[0];
  if (fact) refs.push({ layer: "semantic", ref: fact.id });
  if (habit) refs.push({ layer: "procedural", ref: habit.key });
  return refs;
}

/**
 * Búsqueda (`GET /v1/memory/search`). El backend hace embed + ANN en los hechos y los
 * momentos y devuelve siempre los más cercanos; el mock hace un match por substring
 * (case-insensitive) sobre el texto de cada ítem y asigna un score decreciente, suficiente
 * para construir la UI.
 */
export function searchMemoryList(list: MemoryList, query: string): MemorySearchHit[] {
  const q = query.trim().toLowerCase();
  if (q.length === 0) return [];
  const hits: Omit<MemorySearchHit, "score">[] = [];

  for (const item of list.semantic.items) {
    if (item.content.toLowerCase().includes(q)) {
      hits.push({
        layer: "semantic",
        ref: item.id,
        snippet: item.content,
        occurred_at: item.created_at,
      });
    }
  }
  for (const item of list.episodic.items) {
    if (item.summary.toLowerCase().includes(q)) {
      hits.push({
        layer: "episodic",
        ref: item.id,
        snippet: item.summary,
        occurred_at: item.occurred_at,
      });
    }
  }
  // Score decreciente por orden de aparición (mock determinista, 0..1).
  return hits.map((hit, i) => ({ ...hit, score: Math.max(0.5, 0.95 - i * 0.08) }));
}

const memoryNotFound = () =>
  HttpResponse.json({ detail: "memoria no encontrada" }, { status: 404 });

const invalidLayer = () =>
  HttpResponse.json(
    { error: "validation", detail: "layer inválida", field: "layer" },
    { status: 422 },
  );

/** Un parámetro de paginado: su valor, el de por defecto, o `null` si está fuera de rango. */
function pageParam(raw: string | null, fallback: number, min: number, max: number): number | null {
  if (raw === null) return fallback;
  const n = Number(raw);
  return Number.isInteger(n) && n >= min && n <= max ? n : null;
}

export const memoryHandlers = [
  // `GET /v1/memory` — agrupado por capa, o una sola rama con `?layer=`. `limit` (50, hasta
  // 100) y `offset` valen para cada capa; `total` es siempre el de verdad.
  http.get(apiUrl("/v1/memory"), ({ request }) => {
    const url = new URL(request.url);
    const layer = url.searchParams.get("layer");
    const list = getStore();

    const limit = pageParam(url.searchParams.get("limit"), 50, 1, 100);
    const offset = pageParam(url.searchParams.get("offset"), 0, 0, Number.MAX_SAFE_INTEGER);
    if (limit === null || offset === null) {
      return HttpResponse.json(
        { error: "validation", detail: "paginado inválido", field: "limit" },
        { status: 422 },
      );
    }
    const page = <T>({ items, total }: { items: T[]; total: number }) => ({
      items: items.slice(offset, offset + limit),
      total,
    });

    if (layer === null) {
      return HttpResponse.json({
        semantic: page(list.semantic),
        episodic: page(list.episodic),
        procedural: page(list.procedural),
      });
    }
    if (layer === "semantic") return HttpResponse.json(page(list.semantic));
    if (layer === "episodic") return HttpResponse.json(page(list.episodic));
    if (layer === "procedural") return HttpResponse.json(page(list.procedural));
    return invalidLayer();
  }),

  // `GET /v1/memory/search?q=`.
  // Va antes de `:layer/:ref` por claridad (no colisiona: `search` es 1 segmento).
  http.get(apiUrl("/v1/memory/search"), ({ request }) => {
    const q = new URL(request.url).searchParams.get("q") ?? "";
    const results = searchMemoryList(getStore(), q);
    const response: MemorySearchResponse = { query: q, total: results.length, results };
    return HttpResponse.json(response);
  }),

  // `GET /v1/memory/{layer}/{ref}` — detalle de un ítem. 422 capa inválida,
  // 404 ref inexistente (mismo 404 que una ajena: sin oráculo de existencia).
  http.get(apiUrl("/v1/memory/:layer/:ref"), ({ params }) => {
    const layer = String(params.layer);
    const ref = decodeURIComponent(String(params.ref));
    if (!VALID_LAYERS.has(layer)) return invalidLayer();
    const item = findMemoryItem(layer, ref);
    return item ? HttpResponse.json(item) : memoryNotFound();
  }),

  // `PATCH /v1/memory/{layer}/{ref}` — edita un ítem. semantic→content,
  // procedural→value; episodic devuelve 405 (el summary lo genera el worker).
  http.patch(apiUrl("/v1/memory/:layer/:ref"), async ({ params, request }) => {
    const layer = String(params.layer);
    const ref = decodeURIComponent(String(params.ref));
    if (!VALID_LAYERS.has(layer)) return invalidLayer();
    if (layer === "episodic") {
      return HttpResponse.json({ detail: "no se puede editar un episodio" }, { status: 405 });
    }

    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    const item = findMemoryItem(layer, ref);
    if (!item) return memoryNotFound();

    if (layer === "semantic") {
      const content = body?.content;
      if (typeof content !== "string" || content.length < 1 || content.length > 4096) {
        return HttpResponse.json(
          { error: "validation", detail: "content inválido", field: "content" },
          { status: 422 },
        );
      }
      Object.assign(item, { content, updated_at: new Date().toISOString() });
      return HttpResponse.json(item);
    }

    // procedural
    const value = body?.value;
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      return HttpResponse.json(
        { error: "validation", detail: "value inválido", field: "value" },
        { status: 422 },
      );
    }
    Object.assign(item, { value, updated_at: new Date().toISOString() });
    return HttpResponse.json(item);
  }),

  // `DELETE /v1/memory/{layer}/{ref}` — borra un ítem (las 3 capas). 204 sin body.
  http.delete(apiUrl("/v1/memory/:layer/:ref"), ({ params }) => {
    const layer = String(params.layer);
    const ref = decodeURIComponent(String(params.ref));
    if (!VALID_LAYERS.has(layer)) return invalidLayer();

    const list = getStore();
    let removed = false;
    if (layer === "semantic") {
      const i = list.semantic.items.findIndex((x) => x.id === ref);
      if (i !== -1) {
        list.semantic.items.splice(i, 1);
        list.semantic.total = list.semantic.items.length;
        removed = true;
      }
    } else if (layer === "episodic") {
      const i = list.episodic.items.findIndex((x) => x.id === ref);
      if (i !== -1) {
        list.episodic.items.splice(i, 1);
        list.episodic.total = list.episodic.items.length;
        removed = true;
      }
    } else {
      const i = list.procedural.items.findIndex((x) => x.key === ref);
      if (i !== -1) {
        list.procedural.items.splice(i, 1);
        list.procedural.total = list.procedural.items.length;
        removed = true;
      }
    }
    return removed ? new HttpResponse(null, { status: 204 }) : memoryNotFound();
  }),

  // `GET /v1/memory/export` — export versionado de las 3 capas completas
  // (descifradas, sin paginar). El shape sigue `MemoryExportSchema`.
  http.get(apiUrl("/v1/memory/export"), () => {
    const list = getStore();
    return HttpResponse.json({
      version: 1,
      exported_at: new Date().toISOString(),
      semantic: list.semantic.items,
      episodic: list.episodic.items,
      procedural: list.procedural.items,
    });
  }),

  // `POST /v1/memory/wipe` — preview (`?dry_run=true`) o execute.
  //
  // dry_run=true  → 200 con conteos actuales (lo que se borraría). No muta.
  // execute       → valida `expected_*`; si no coinciden con el recount →
  //                 409 con conteos actuales y NO borra nada (guarda de
  //                 intención, regla #3). Si coinciden → vacía las 3 capas.
  http.post(apiUrl("/v1/memory/wipe"), async ({ request }) => {
    const url = new URL(request.url);
    const isDryRun = url.searchParams.get("dry_run") === "true";
    const list = getStore();

    const semantic = list.semantic.items.length;
    const episodic = list.episodic.items.length;
    const procedural = list.procedural.items.length;
    const total = semantic + episodic + procedural;

    if (isDryRun) {
      return HttpResponse.json({ semantic, episodic, procedural, total });
    }

    // Execute: requiere body con los expected_* (guarda de intención).
    const json = await request.json().catch(() => null);
    const parsed = MemoryWipeConfirmSchema.safeParse(json);
    if (!parsed.success) {
      return HttpResponse.json(
        { error: "validation", detail: "body inválido: faltan o son inválidos expected_*" },
        { status: 422 },
      );
    }

    const { expected_semantic, expected_episodic, expected_procedural } =
      parsed.data as MemoryWipeConfirm;

    // Reconteo actual; si no coincide con los expected → 409, sin borrar nada.
    if (
      expected_semantic !== semantic ||
      expected_episodic !== episodic ||
      expected_procedural !== procedural
    ) {
      return HttpResponse.json(
        {
          message: "los conteos cambiaron, revisá de nuevo",
          semantic,
          episodic,
          procedural,
          total,
        },
        { status: 409 },
      );
    }

    // Coinciden → vaciar las 3 capas del store.
    list.semantic.items = [];
    list.semantic.total = 0;
    list.episodic.items = [];
    list.episodic.total = 0;
    list.procedural.items = [];
    list.procedural.total = 0;

    return HttpResponse.json({ semantic, episodic, procedural, total });
  }),
];
