/**
 * Banco de copy del DECK institucional (/presentacion) — 33 láminas en 11
 * secciones. Mismo canon de voz que `ynara.ts` (voseo, editorial, sin
 * tics de chatbot, sin emojis). Reusa la copy canónica de la landing donde
 * aplica y agrega lo que la landing no tiene (marca, evento, promoción, roadmap).
 *
 * Cambios de §8 aplicados: "Gratuito" (no "Gratis"), 4 verbos LOCKED con
 * Aconseja = intersección, precio en USD y ARS, etimología honesta (sin
 * asterisco, sin "Sara").
 */

import { feel, problem, site } from "@/content/ynara";

/* ──────────────────────────────────────────────────────────────────────────
 * META — fuente ÚNICA del orden, el mundo (oscuro/marfil), el registro
 * (caos/calma/nodos → color del acento) y la fase del campo WebGL por lámina.
 *
 * `field` = progress 0..1 del timeline maestro de CascadeField
 * (window.__setFieldProgress). Mapa de fases:
 *   ~0.05 olas turbulentas (CAOS) · ~0.30 seda serena · ~0.45 plano azul (CALMA)
 *   ~0.60 nodos + violeta (campo de nodos) · ~0.90 seda tenue de cierre.
 * El Deck interpola entre láminas → avanzar de una lámina caos a una calma
 * ES la morfología turbulento→sereno (el motor caos↔calma del brief).
 * ────────────────────────────────────────────────────────────────────────── */

/** `ivory` es la mesa de la landing (1–10: el lío, la marca, la página);
 *  `dark`, la noche de la guía (de la plata en adelante). */
export type DeckWorld = "dark" | "ivory";
export type DeckRegister = "chaos" | "calma" | "nodes";

export interface DeckSlideMeta {
  id: number; // 1..33
  section: string; // sección institucional (§5), para aria/nav
  title: string; // etiqueta corta para el índice
  world: DeckWorld;
  register: DeckRegister;
  field: number; // fase del campo (0..1)
}

export const DECK_SLIDES: readonly DeckSlideMeta[] = [
  {
    id: 1,
    section: "Presentarnos",
    title: "Ynara",
    world: "ivory",
    register: "calma",
    field: 0.12,
  },
  {
    id: 2,
    section: "Presentarnos",
    title: "Qué es Ynara",
    world: "ivory",
    register: "calma",
    field: 0.3,
  },
  {
    id: 3,
    section: "El problema",
    title: "Ocho apps",
    world: "ivory",
    register: "chaos",
    field: 0.05,
  },
  {
    id: 4,
    section: "Storytelling",
    title: "Un día",
    world: "ivory",
    register: "chaos",
    field: 0.04,
  },
  {
    id: 5,
    section: "Storytelling",
    title: "Un día · imagen",
    world: "ivory",
    register: "chaos",
    field: 0.05,
  },
  {
    id: 6,
    section: "Storytelling",
    title: "Un día · imagen",
    world: "ivory",
    register: "chaos",
    field: 0.06,
  },
  {
    id: 7,
    section: "Desarrollo de la marca",
    title: "Calma en el caos",
    world: "ivory",
    register: "nodes",
    field: 0.55,
  },
  {
    id: 8,
    section: "Desarrollo de la marca",
    title: "Nombre e isotipo",
    world: "ivory",
    register: "calma",
    field: 0.45,
  },
  {
    id: 9,
    section: "Desarrollo de la marca",
    title: "Tipografía y color",
    world: "ivory",
    register: "calma",
    field: 0.45,
  },
  {
    id: 10,
    section: "Landing page",
    title: "La página",
    world: "ivory",
    register: "calma",
    field: 0.4,
  },
  {
    id: 11,
    section: "Monetización",
    title: "Planes",
    world: "dark",
    register: "calma",
    field: 0.45,
  },
  {
    id: 12,
    section: "Monetización",
    title: "Viabilidad",
    world: "dark",
    register: "calma",
    field: 0.45,
  },
  // ── Lanzamiento (Nerdearla 2026): piezas físicas → folletería → stand →
  //    equipo acreditado → merch (remera + buzo → resto de objetos) →
  //    escenario → demo. Cada imagen en su propia lámina, grande y clara. ──
  {
    id: 13,
    section: "Lanzamiento",
    title: "Piezas",
    world: "dark",
    register: "calma",
    field: 0.24,
  },
  {
    id: 14,
    section: "Lanzamiento",
    title: "Folletería",
    world: "dark",
    register: "calma",
    field: 0.3,
  },
  {
    id: 15,
    section: "Lanzamiento",
    title: "El stand",
    world: "dark",
    register: "calma",
    field: 0.26,
  },
  {
    id: 16,
    section: "Lanzamiento",
    title: "El equipo",
    world: "dark",
    register: "calma",
    field: 0.28,
  },
  // Merch: remera + buzo primero (los dos ítems que pidió Mateo), después el
  // resto de objetos (3 renders). Section queda "Promoción" (categoría real
  // del contenido) aunque narrativamente viven acá, pegados al equipo.
  {
    id: 17,
    section: "Promoción",
    title: "Objetos",
    world: "dark",
    register: "calma",
    field: 0.45,
  },
  {
    id: 18,
    section: "Promoción",
    title: "Objetos",
    world: "dark",
    register: "calma",
    field: 0.45,
  },
  {
    id: 19,
    section: "Promoción",
    title: "Objetos",
    world: "dark",
    register: "calma",
    field: 0.45,
  },
  {
    id: 20,
    section: "Lanzamiento",
    title: "El escenario",
    world: "dark",
    register: "calma",
    field: 0.28,
  },
  {
    id: 21,
    section: "Lanzamiento",
    title: "La demo",
    world: "dark",
    register: "calma",
    field: 0.3,
  },
  {
    id: 22,
    section: "De la pretesis a la tesis",
    title: "Lo que prometimos",
    world: "dark",
    register: "calma",
    field: 0.45,
  },
  {
    id: 23,
    section: "De la pretesis a la tesis",
    title: "Y además",
    world: "dark",
    register: "calma",
    field: 0.4,
  },
  // ── Promoción (resto): UNA lámina por pieza (Redes: 4 posts + historia;
  //    Vía pública: 3 formatos) — cada una con su proporción real, sin
  //    compartir grilla. Las imágenes mandan; el rótulo dice qué es. ──
  { id: 24, section: "Promoción", title: "Redes", world: "dark", register: "chaos", field: 0.05 },
  { id: 25, section: "Promoción", title: "Redes", world: "dark", register: "chaos", field: 0.05 },
  { id: 26, section: "Promoción", title: "Redes", world: "dark", register: "chaos", field: 0.05 },
  { id: 27, section: "Promoción", title: "Redes", world: "dark", register: "chaos", field: 0.05 },
  {
    id: 28,
    section: "Promoción",
    title: "Redes · historia",
    world: "dark",
    register: "calma",
    field: 0.3,
  },
  {
    id: 29,
    section: "Promoción",
    title: "Vía pública",
    world: "dark",
    register: "chaos",
    field: 0.06,
  },
  {
    id: 30,
    section: "Promoción",
    title: "Vía pública",
    world: "dark",
    register: "chaos",
    field: 0.06,
  },
  {
    id: 31,
    section: "Promoción",
    title: "Vía pública",
    world: "dark",
    register: "chaos",
    field: 0.06,
  },
  { id: 32, section: "Cierre", title: "Cierre", world: "dark", register: "calma", field: 0.32 },
  { id: 33, section: "Cierre", title: "Gracias", world: "dark", register: "calma", field: 0.9 },
] as const;

export const TOTAL_SLIDES = DECK_SLIDES.length;

/** Color del acento (diamante de eyebrow, marcadores) por registro. §7: caos→violeta, calma→azul. */
export const REGISTER_ACCENT: Record<DeckRegister, string> = {
  chaos: "var(--c-violet)",
  calma: "var(--c-blue-bright)",
  nodes: "var(--c-violet)",
};

/* ──────────────────────────────────────────────────────────────────────────
 * CONTENIDO POR LÁMINA
 * ────────────────────────────────────────────────────────────────────────── */

// L01 · Presentarnos
export const d01 = {
  tagline: site.tagline, // "Tu asistente personal con memoria."
  authors: ["Facundo Álvarez", "Mateo García", "Mateo Sonzogni"],
  /** Las dos notas que asoman por los bordes de la portada. */
  notes: [
    ["defensa", "de tesis"],
    ["Da Vinci", "2026"],
  ],
} as const;

// L02 · Presentarnos — qué es Ynara (los tres pilares)
export const d02 = {
  eyebrow: "Qué es Ynara",
  lead: "Tu asistente personal con memoria: una sola app para tres cosas que hoy andan sueltas.",
  pillars: [
    { title: "Productividad", line: "Organiza tu día y cierra tareas." },
    { title: "Memoria", line: "Recuerda todo por vos." },
    { title: "Bienestar", line: "Cuida tu energía y tus pausas." },
  ],
  intersection: "Y cuando las tres se encuentran, te aconseja qué hacer.",
} as const;

// L03 · Storytelling — un día (humano)
export const d03 = {
  eyebrow: "Un día",
  statement: "¿Vivís solo, trabajás y estudiás?",
  support:
    "la entrega del martes, el turno con el médico, pagar la luz, responderle a tu familia, acordarte de comer. Lo cargás vos, en tu cabeza.",
} as const;

// Storytelling · Un día — DOS láminas de imagen (las fotos las pega el equipo).
// Mientras `img` esté vacío, la lámina muestra un placeholder pero queda armada.
export const dDia1 = {
  eyebrow: "Un día",
  caption: "La mañana arranca y ya hay diez cosas en la cabeza.",
  img: "/promo/un-dia-manana.webp",
  alt: "De día, frente a una pared cubierta de notas con pendientes, abrumada.",
} as const;
export const dDia2 = {
  eyebrow: "Un día",
  caption: "Llega la noche y seguís corriendo atrás de todo.",
  img: "/promo/un-dia-noche.webp",
  alt: "De noche, llegando a casa con las compras y el teléfono en la mano, todavía corriendo.",
} as const;

// L04 · El problema — el caos (8 apps → 1)
export const d04 = {
  eyebrow: "El problema",
  problemLine: problem.problemLine, // "Vivís entre ocho apps."
  answerLine: problem.answerLine, // "Ynara es una."
  apps: problem.apps, // las ocho apps dispersas
  beats: ["Un audio a las 2:47.", "47 pestañas abiertas.", "El pegamento sos vos."],
} as const;

// L05 · Desarrollo de la marca — calma en el caos (díptico de DOS FOTOS)
export const d05 = {
  eyebrow: "La identidad",
  statement: "Calma en el caos.",
  support: "Tu día es la misma información, enredada. Ynara la pone en orden.",
  // Díptico caos→calma con dos fotos (las pega el equipo). Mientras `img` esté
  // vacío, cada panel muestra un placeholder rotulado y la lámina queda armada.
  chaos: {
    tag: "Tu día",
    img: "/promo/caos-escritorio.webp",
    alt: "Un escritorio desbordado de notas y papeles — el día, enredado.",
  },
  calm: {
    tag: "Con Ynara",
    img: "/promo/calma-escritorio.webp",
    alt: "El mismo escritorio en orden y la persona en calma — el día, resuelto.",
  },
} as const;

// L06a · Desarrollo de marca — NOMBRE E ISOTIPO (lockup + etimología + significado).
export const d06a = {
  eyebrow: "Nombre e isotipo",
  etymology: "De una raíz celta: uno, único. La única presencia que necesitás.",
  notes: [
    { k: "La figura", v: "Una Y que es un brote abriéndose. Memoria que crece." },
    { k: "El diamante", v: "La presencia: Ynara, ahí, atenta." },
  ],
} as const;

// L06b · Desarrollo de marca — TIPOGRAFÍA Y COLOR (el sistema visual, claro).
export const d06b = {
  eyebrow: "Tipografía y color",
  palette: [
    { name: "Azul", role: "Marca", token: "var(--c-blue)", hex: "#2F5AA6" },
    { name: "Violeta", role: "Señal", token: "var(--c-violet)", hex: "#8165A3" },
    { name: "Marfil", role: "Luz", token: "var(--c-ivory)", hex: "#F3F0EA" },
    { name: "Noche", role: "Fondo", token: "var(--c-navy)", hex: "#242C3F" },
    { name: "Índigo", role: "Apoyo", token: "var(--c-indigo)", hex: "#434A82" },
    { name: "Azul violáceo", role: "Apoyo", token: "var(--c-blue-violet)", hex: "#5C6FB3" },
  ],
  typefaces: [
    { name: "Space Grotesk", role: "Display", varName: "var(--font-display)" },
    { name: "DM Sans", role: "Texto", varName: "var(--font-body)" },
  ],
} as const;

// L07 · Landing — capturas reales de la landing (del deck TP3).
export const d07 = {
  eyebrow: "La página",
  statement: "Que entre con dudas y salga con ganas.",
  support:
    "Lo primero que ve alguien interesado no es la app: es la landing. La primera impresión de la marca, antes de descargar nada.",
  shots: [
    { img: "/promo/landing-2026-inicio.webp", alt: "Landing de Ynara — inicio" },
    { img: "/promo/landing-2026-precio.webp", alt: "Landing de Ynara — precio" },
    { img: "/promo/landing-2026-cierre.webp", alt: "Landing de Ynara — cierre y CTA" },
  ],
} as const;

// L10 · Monetización — planes
export const d10 = {
  eyebrow: "Monetización",
  title: "Empezás gratuito. Subís cuando quieras.",
  plans: [
    {
      name: "Gratuito",
      price: "$0",
      period: "para siempre",
      features: ["Todas las funciones", "Tu memoria, cifrada", "Uso diario de chat y voz"],
      featured: false,
    },
    {
      name: "Premium",
      price: "$6.900",
      priceAlt: "En pesos · con Mercado Pago",
      period: "por mes",
      features: ["Todo lo del gratuito", "Más uso de chat por día", "Más uso de voz por día"],
      featured: true,
    },
  ],
  note: "Sin publicidad. Sin venta de datos. Nunca.",
} as const;

// L11 · Monetización — viabilidad
export const d11 = {
  eyebrow: "Viabilidad",
  statement: "Un negocio que funciona.",
  ledger: [
    { num: "$0", title: "Inversión inicial", body: "Cero capital para arrancar." },
    { num: "US$70", title: "Costo mensual", body: "Lo que cuesta sostener la infraestructura." },
    { num: "~15", title: "Break-even", body: "Rentable desde el suscriptor quince." },
  ],
} as const;

// ── Lanzamiento · Nerdearla 2026 — cada pieza en su propia lámina de imagen
//    (DeckGallery), grande y clara. Orden de oratoria: piezas → stand → escenario
//    → demo → equipo → folletería. Las imágenes mandan; el rótulo dice "qué es". ──

// Piezas físicas que ABREN la oratoria: señalética · afiche en Konex · roll-up.
export const dLanzPiezas = {
  eyebrow: "Nerdearla 2026",
  pieces: [
    { img: "/promo/tp3-08.webp", label: "Señalética", alt: "Señalética de Ynara en Nerdearla" },
    {
      img: "/promo/tp3-07.webp",
      label: "Afiche en Konex",
      alt: "Afiche de Ynara en una columna del Konex",
    },
    { img: "/promo/tp3-09.webp", label: "Roll-up", alt: "Roll-up de Ynara en Nerdearla" },
  ],
} as const;

// El stand — una sola imagen grande.
export const dLanzStand = {
  eyebrow: "El stand",
  pieces: [{ img: "/promo/tp3-03.webp", alt: "El stand de Ynara en Nerdearla 2026" }],
  caption: "El stand de Ynara, donde la gente se acercó a probarla.",
} as const;

// El escenario — imagen real del escenario principal, grande y al frente (antes
// era un fondo fantasma a opacidad 0.13 y sólo se veía el título).
export const dLanzEscenario = {
  eyebrow: "El escenario",
  pieces: [{ img: "/promo/tp3-02.webp", alt: "Ynara en el escenario principal de Nerdearla 2026" }],
  caption: "Escenario principal de Nerdearla · charla en formato TED.",
} as const;

// El equipo acreditado — las tres credenciales del equipo fundador.
export const dLanzEquipo = {
  eyebrow: "El equipo, acreditado",
  pieces: [
    { img: "/promo/tp3-04.webp", label: "Facundo Álvarez", alt: "Credencial de Facundo Álvarez" },
    { img: "/promo/tp3-05.webp", label: "Mateo García", alt: "Credencial de Mateo García" },
    { img: "/promo/tp3-06.webp", label: "Mateo Sonzogni", alt: "Credencial de Mateo Sonzogni" },
  ],
} as const;

// La folletería — folleto + flyers, lado a lado. Cierra el recap del evento.
export const dLanzFolleteria = {
  eyebrow: "Folletería",
  pieces: [
    { img: "/promo/tp3-10.webp", label: "Folleto", alt: "Folleto tríptico de Ynara" },
    { img: "/promo/tp3-11.webp", label: "Flyers", alt: "Flyers de Ynara" },
  ],
} as const;

// L13 · Lanzamiento — la demo (actuada)
export const d13 = {
  eyebrow: "La demo",
  statement: "Ynara, en treinta segundos.",
  chats: feel.chats.slice(0, 2),
  fallback: "Plan B: captura fija si no responde en 5 s",
} as const;

// Promoción · Redes — publicaciones e historia reales de Instagram. UNA
// lámina por pieza (no comparten grilla) para que cada una tenga su espacio
// y su proporción real — nada de letterbox por apretar 2-3 en una fila.
export const dRedes = {
  eyebrow: "Promoción · Redes",
  caption: "@ynara.app — no publicita la solución, documenta el problema.",
} as const;

export const dRedesAnsiedad = {
  img: "/promo/ig-post-ansiedad-pestana.webp",
  alt: "Publicación de Instagram de Ynara — «Ansiedad de pestaña»",
  fit: "contain",
  aspect: "4/5",
} as const;

export const dRedesAtencion = {
  img: "/promo/ig-post-atencion-fragmentada.webp",
  alt: "Publicación de Instagram de Ynara — «Atención fragmentada»",
  fit: "contain",
  aspect: "4/5",
} as const;

export const dRedesTareas = {
  img: "/promo/ig-post-tareas.webp",
  alt: "Publicación de Instagram de Ynara — lista de tareas surreal",
  fit: "contain",
  aspect: "4/5",
} as const;

export const dRedesTweet = {
  img: "/promo/ig-post-tweet.webp",
  alt: "Publicación de Instagram de Ynara en formato tweet — «Desesperación» #mePaso",
  fit: "contain",
  aspect: "4/5",
} as const;

// Promoción · Redes — historia (formato vertical 9:16, lámina propia).
export const dRedesHistoria = {
  eyebrow: "Promoción · Redes",
  caption: "Historia de Instagram — el swipe-up lleva directo a probar la demo.",
  img: "/promo/ig-historia.webp",
  alt: "Historia de Instagram de Ynara — «Foco. Memoria. Presencia» con CTA a probar",
  fit: "contain",
  aspect: "9/16",
} as const;

// Promoción · Vía pública — renders reales de OOH. UN formato por lámina
// (cartel de calle, parada de colectivo, afiche guerrilla) — mismo criterio
// que Redes: cada pieza con su proporción real, sin compartir grilla.
export const dViaPublica = {
  eyebrow: "Promoción · Vía pública",
} as const;

export const dViaCartelCalle = {
  img: "/promo/via-publica-cartel-calle.webp",
  label: "Cartel de calle",
  alt: "Cartel grande de Ynara en un lote urbano — «Ynara habla en calma»",
  fit: "contain",
  aspect: "3/2",
  caption: "Tu propio caos, en la calle.",
} as const;

export const dViaParadaColectivo = {
  img: "/promo/via-publica-parada-colectivo.webp",
  label: "Parada de colectivo",
  alt: "Pantalla de Ynara en una parada de colectivo — «Orden que te acompaña»",
  fit: "contain",
  aspect: "3/2",
} as const;

export const dViaAfichePerdida = {
  img: "/promo/via-publica-afiche-perdida.webp",
  label: "Afiche «Perdida»",
  alt: "Afiche guerrilla de Ynara estilo aviso de mascota perdida — «Perdida: mi paciencia después de las 16hs»",
  fit: "contain",
  aspect: "3/2",
} as const;

// Promoción · Objetos — renders reales de producto (TP2), en TRES láminas de
// hasta 3 imágenes grandes rotuladas (3 + 2 + 2). La marca hecha objeto.
export const d16 = {
  eyebrow: "Promoción · Objetos",
  caption: "La marca que se toca.",
  a: [
    { img: "/promo/tp2-01.webp", label: "Funda negra", alt: "Funda de teléfono negra de Ynara" },
    { img: "/promo/tp2-02.webp", label: "Funda marfil", alt: "Funda de teléfono marfil de Ynara" },
    {
      img: "/promo/tp2-03.webp",
      label: "Soporte-cargador",
      alt: "Soporte-cargador MagSafe de Ynara",
    },
  ],
  b: [
    {
      img: "/promo/tp2-04.webp",
      label: "Lapicera que graba reuniones",
      alt: "Lapicera que graba reuniones, de Ynara",
    },
    { img: "/promo/tp2-05.webp", label: "Remera", alt: "Remera azul de Ynara" },
  ],
  c: [
    { img: "/promo/tp2-06.webp", label: "Buzo", alt: "Buzo azul de Ynara" },
    { img: "/promo/tp2-07.webp", label: "Tote", alt: "Tote crudo de Ynara" },
  ],
} as const;

// L17 · De la pretesis a la tesis — las tres funcionalidades que la pretesis
// prometía como «próximas», hechas. Verificado en el repo y en producción el
// 2026-12-17: voz por API con ElevenLabs (ADR-029; Scribe v2 y Flash v2.5
// prendidos en el VPS), la web instalable que se adapta al celular y a la
// computadora sobre la misma cuenta, y Google Calendar de lectura (ADR-041),
// ingreso con Google (ADR-032) y avisos por Web Push (ADR-042).
export const d17 = {
  eyebrow: "De la pretesis a la tesis",
  statement: "Lo que prometimos, ya está hecho.",
  promises: [
    {
      title: "Voz propia",
      shots: ["/promo/app/voz.webp"],
      alt: "Modo Voz de Ynara: la esfera de la marca escuchando",
      done: "Le hablás y te contesta con una voz natural. Modo Voz con la esfera de la marca, y cualquier respuesta escrita se puede escuchar.",
    },
    {
      title: "Multidispositivo",
      shots: ["/promo/app/chat.webp", "/promo/app/chat-celular.webp"],
      alt: "El chat de Ynara en la computadora y en el celular",
      done: "La misma cuenta y la misma memoria en el celular y en la computadora. La app se adapta a cada pantalla y se instala.",
    },
    {
      title: "Integraciones",
      shots: ["/promo/app/agenda-mes.webp"],
      alt: "Agenda de Ynara en vista de mes, con los eventos del calendario",
      done: "Tus eventos de Google Calendar aparecen en la Agenda y en Hoy. Entrás con Google, y los avisos llegan al dispositivo.",
    },
  ],
} as const;

// L17b · De la pretesis a la tesis — lo que se sumó sin estar prometido.
// Verificado en el repo el 2026-12-17: modo automático (ADR-030/035, prendido en
// producción), red de Memoria con zoom y búsqueda, Agenda en Día/Semana/Mes,
// avisos con botones (ADR-042) y planes con Mercado Pago (ADR-043, código listo;
// el cobro está apagado en producción, por eso dice «listo para cobrar»).
export const d17b = {
  eyebrow: "De la pretesis a la tesis",
  statement: "Y sumamos lo que no habíamos prometido.",
  lead: "Por debajo de todo, el modo automático: Ynara elige el modo con cada mensaje.",
  extras: [
    {
      title: "Tu memoria, a la vista",
      body: "Una red de recuerdos que recorrés, buscás y corregís.",
      img: "/promo/app/memoria.webp",
    },
    {
      title: "Agenda completa",
      body: "Día, semana y mes, con tus tareas y tus eventos juntos.",
      img: "/promo/app/agenda-semana.webp",
    },
    {
      title: "Avisos a tiempo",
      body: "Recordatorios en el celular, con «Hecho» y «En 10 minutos».",
      img: "/promo/app/hoy.webp",
    },
    {
      title: "Planes",
      body: "Gratuito y Premium con Mercado Pago, listo para cobrar.",
      img: "/promo/app/premium.webp",
    },
  ],
} as const;

// L18 · Cierre
export const d18 = {
  eyebrow: "Acceso anticipado · 2026",
  synthesis: "No tenés que acordarte de todo. Para eso está Ynara.",
  signoff: site.signoff, // "Pensar mejor, recordar siempre."
  // El QR lleva a /descargar de la web: en Android instala desde Chrome con un
  // botón; en iPhone muestra los pasos de Safari (no hay tiendas todavía).
  qr: {
    img: "/promo/qr-descargar.svg",
    url: "https://yanarapp.mateogs.tech/descargar",
    label: "Escaneá y llevate Ynara",
    hint: "Android, desde Chrome · iPhone, desde Safari",
  },
} as const;

// L19 · Gracias — cierre humano. Mundo oscuro. Logo grande + nombres del equipo.
export const dGracias = {
  word: "Gracias",
  authors: ["Facundo Álvarez", "Mateo García", "Mateo Sonzogni"],
  /** Las dos notas que asoman por los bordes de la portada. */
  notes: [
    ["defensa", "de tesis"],
    ["Da Vinci", "2026"],
  ],
} as const;
