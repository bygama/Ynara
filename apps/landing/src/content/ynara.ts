/**
 * Banco de copy de Ynara — fuente única de texto para todas las secciones.
 * Voz: voseo, directa, sin tics de chatbot, sin emojis, editorial.
 * Basado en Brief, Elección del Nombre, Business Model Canvas y TONE-OF-VOICE.
 */

export const site = {
  name: "Ynara",
  domain: "ynara.mateogs.tech",
  /** La app (apps/web): a donde llevan los botones de acceso. */
  app: "https://yanarapp.mateogs.tech",
  tagline: "Tu asistente personal con memoria.",
  signoff: "Pensar mejor, recordar siempre.",
  description:
    "Ynara es tu asistente personal con memoria: una sola app que organiza tu vida, recuerda todo y te acompaña. Sin publicidad y sin venta de datos.",
  verbs: ["Organiza", "Recuerda", "Acompaña"],
} as const;

export const nav = {
  links: [
    { label: "Qué hace", href: "#producto" },
    { label: "Demo", href: "#voz" },
    { label: "Privacidad", href: "#privacidad" },
    { label: "Precio", href: "#precio" },
  ],
  cta: { label: "Quiero sumarme", href: site.app },
} as const;

export const hero = {
  eyebrow: "Asistente personal con memoria",
  wordmark: "Ynara",
  // El valor en una línea: QUÉ es y QUÉ hace. El acento va en la palabra clave.
  value: "Una sola app para *organizar* tu vida, *recordar* todo y *acompañarte* cada día.",
  sub: "Hoy saltás entre agenda, notas, recordatorios y una IA suelta. Ynara junta todo eso en una — y aprende cómo sos.",
  badge: "Acceso anticipado · En el navegador · 2026",
  ctaPrimary: { label: "Quiero sumarme", href: site.app },
  ctaSecondary: { label: "Ver cómo funciona", href: "#producto" },
} as const;

export const problem = {
  eyebrow: "El problema",
  // Statement grande del beat "problema" (una idea por pantalla, legible).
  statement: "Vivís entre ocho apps. Ynara es una.",
  problemLine: "Vivís entre ocho apps.",
  answerLine: "Ynara es una.",
  support:
    "Agenda, notas, recordatorios, una IA para preguntar, una app de bienestar. Ninguna se habla con la otra — el pegamento sos vos.",
  // Las "ocho apps" dispersas (el caos que Ynara reemplaza).
  apps: [
    "Agenda",
    "Notas",
    "Recordatorios",
    "Una IA suelta",
    "Bienestar",
    "Tareas",
    "Calendario",
    "Notas de voz",
  ],
  // Intro de la sección horizontal (lleva a las cards).
  pillarsEyebrow: "Lo que hace por vos",
  pillarsIntro:
    "Una sola app. Tres pilares que ninguna otra junta — y un cuarto que nace donde se tocan.",
  layers: [
    {
      key: "productividad",
      title: "Productividad",
      note: "Organiza y ejecuta.",
      features: [
        "Agendás por chat: «dentista mañana a las 7» y listo",
        "Cierra tareas en un mensaje, sin formularios",
        "Se anticipa: te arma el día antes de que lo pidas",
      ],
    },
    {
      key: "memoria",
      title: "Memoria",
      note: "Recuerda tu contexto.",
      features: [
        "Nombres, charlas y decisiones, con fecha y contexto",
        "Cita textual lo que recuerda — nunca inventa",
        "Le preguntás natural: «¿qué libro me recomendó Sofi?»",
      ],
    },
    {
      key: "bienestar",
      title: "Bienestar",
      note: "Acompaña sin invadir.",
      features: [
        "Lee tu energía y tus patrones de descanso",
        "Te frena antes del burnout, no después",
        "Está cuando la necesitás; se corre cuando no",
      ],
    },
    {
      key: "aconseja",
      title: "Aconseja",
      note: "Sugiere, no impone.",
      features: [
        "Te sugiere qué priorizar según tu energía y tus plazos",
        "Propone el próximo paso; la decisión la tomás vos",
        "Cada consejo sale de tu contexto, no de un manual genérico",
      ],
    },
  ],
  intersection: "Ninguna junta las tres. Ynara vive donde se tocan — y ahí te aconseja qué hacer.",
  competitors: [
    { name: "Motion", does: "organiza", but: "no recuerda ni acompaña." },
    { name: "Pi", does: "acompaña", but: "no organiza." },
    { name: "Notion AI", does: "produce", but: "no se adapta a vos." },
  ],
} as const;

export const memory = {
  eyebrow: "Privacidad",
  wordmark: "Memoria",
  // Statement grande del beat "confianza" — clave para que descarguen.
  statement: "Tus datos son tuyos. No se venden, nunca.",
  support:
    "Ynara te recuerda de verdad — nombres, charlas, tu forma de hacer las cosas. Esa memoria vive en la infraestructura de Ynara, y tus charlas, sus resúmenes y los hechos que aprende de vos se guardan cifrados. Para responderte usa modelos de proveedores externos: les llega solo lo necesario, y solo trabajamos con los que no entrenan con tus datos.",
  layers: [
    { title: "Semántica", body: "Quién sos y qué te importa: nombres, gustos, rutinas." },
    { title: "Episódica", body: "Lo que pasó: cada conversación, con su fecha y contexto." },
    { title: "Procedural", body: "Cómo hacés las cosas: tus atajos, tu forma de trabajar." },
  ],
  pull: "Cita textual lo que recuerda. Nunca inventa.",
  privacy: ["Sin venta de datos", "Sin publicidad", "Sin entrenar con tus datos"],
} as const;

export const feel = {
  eyebrow: "Cómo se siente",
  wordmark: "Voz",
  title: "Habla como una persona.",
  support:
    "Directa, sin sermones. Le escribís en una línea y resuelve. Cuando no sabe algo, te lo dice.",
  chats: [
    {
      mode: "Productividad",
      user: "agendá dentista mañana a las 7",
      ynara: "Listo, agendado mañana 19hs.",
    },
    {
      mode: "Memoria",
      user: "¿cómo se llamaba el libro que me recomendaron?",
      ynara: "“La sustancia”, te lo pasó Sofi el 12 de mayo.",
    },
    {
      mode: "Bienestar",
      user: "estoy fundido, ¿paro un rato?",
      ynara: "Venís a full hace 3 días. Una pausa de 20 min te viene bien.",
    },
  ],
} as const;

export const pricing = {
  eyebrow: "Precio",
  wordmark: "Gratuito",
  statement:
    "Todo Ynara, gratis para siempre. Premium suma más uso de chat y de voz por día, por $6.900 al mes.",
  title: "Empezás gratis. Subís cuando quieras.",
  lead: "Todas las funciones, gratis para siempre. La suscripción suma más uso por día.",
  plans: [
    {
      name: "Gratuito",
      price: "$0",
      period: "para siempre",
      features: ["Todas las funciones", "Tu memoria, cifrada", "Uso diario de chat y voz"],
      cta: "Quiero sumarme",
      featured: false,
    },
    {
      name: "Premium",
      price: "$6.900",
      period: "por mes",
      features: ["Todo lo del gratuito", "Más uso de chat por día", "Más uso de voz por día"],
      cta: "Quiero sumarme",
      featured: true,
    },
  ],
  note: "Sin publicidad. Sin venta de datos. Nunca.",
} as const;

export const cta = {
  eyebrow: "Acceso anticipado · 2026",
  title: "Pensar mejor, recordar siempre.",
  statement:
    "Ya podés usarla desde el navegador, en la compu o en el celular. Las apps para iOS y Android llegan más adelante.",
  lead: "Tu asistente personal con memoria. Ya podés usarla desde el navegador.",
  primary: {
    label: "Quiero sumarme",
    href: site.app,
  },
  stores: ["App Store — Próximamente", "Google Play — Próximamente"],
} as const;

export const footer = {
  tagline: "Organiza. Recuerda. Acompaña.",
  columns: [
    {
      title: "Producto",
      links: [
        { label: "Qué hace", href: "#producto" },
        { label: "Demo", href: "#voz" },
        { label: "Privacidad", href: "#privacidad" },
        { label: "Precio", href: "#precio" },
      ],
    },
    {
      title: "Sumate",
      links: [
        { label: "Acceso", href: site.app },
        // Ahí está también el contacto: todavía no hay una casilla propia de Ynara.
        { label: "Política de privacidad", href: `${site.app}/privacidad` },
      ],
    },
  ],
  meta: "Hecho en Argentina",
} as const;
