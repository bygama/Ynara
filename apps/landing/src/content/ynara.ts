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
    "Agenda, pendientes y recordatorios en una sola app, con una IA que se acuerda de lo que le contás. Es gratis, en la compu o en el celular.",
  verbs: ["Organiza", "Recuerda", "Acompaña"],
} as const;

export const nav = {
  links: [
    { label: "Qué hace", href: "#producto" },
    { label: "Memoria", href: "#memoria" },
    { label: "Tus datos", href: "#tus-datos" },
    { label: "Precio", href: "#precio" },
    { label: "Preguntas", href: "#preguntas" },
  ],
  cta: { label: "Abrir Ynara", href: site.app },
} as const;

export const hero = {
  title: ["Entra el lío.", "Sale tu día."],
  what: "Tu asistente personal con memoria.",
  lead: "Agenda, pendientes y recordatorios en una sola app, con una IA que se acuerda de lo que le contás. Escribile como te salga y ella lo ordena.",
  ctaPrimary: { label: "Abrir Ynara", href: site.app },
  ctaSecondary: { label: "Ver cómo funciona", href: "#producto" },
  // El lío de la mesa. Casi todo es lo mismo que en la pantalla ya aparece ordenado.
  papers: {
    alt: "Papeles y mensajes sueltos en la mesa: una factura de gas que vence el 18, una nota que dice «llamar a mamá!!», la tarjeta de la dentista, una hoja de cuaderno con la fecha del parcial, el afiche del cumple de Caro, una alarma para devolver un libro, y un mensaje y un audio de Sofi.",
    bill: {
      title: "FACTURA DE GAS",
      period: "Bimestre 05/2026",
      rows: [
        ["Consumo", "19.204,10"],
        ["Cargo fijo", "2.310,00"],
        ["Impuestos", "1.965,90"],
      ],
      total: "$ 23.480",
      due: "VENCE 18/12",
    },
    mom: ["llamar a", "mamá!!"],
    appointment: {
      name: "Dra. Ruiz",
      specialty: "Odontología",
      label: "Próximo turno",
      when: "mié 16, 19 hs",
    },
    exam: {
      title: "PARCIAL!!",
      lines: ["martes 22, 9 hs", "aula 4"],
      reminder: "repasar cap. 3 y 4",
    },
    chat: {
      from: "Sofi",
      text: "tenés que ver La sustancia, te va a encantar",
      time: "23:39",
    },
    voice: { from: "Sofi", length: "1:47", time: "23:41" },
    flyer: {
      day: "el sábado",
      title: ["CUMPLE", "DE", "CARO"],
      when: "19/12, 21 hs",
      bring: ["traé algo", "para tomar"],
    },
    alarm: { app: "Alarma", text: "devolver el libro!!", time: "ahora" },
    // Estos llegan después, a los lugares que quedaron vacíos.
    ticket: { from: "Retiro", to: "Rosario", day: "Viernes 18", time: "06:30" },
    gifts: {
      title: "REGALOS!!",
      lines: ["papá calza 42", "mamá talle M"],
      reminder: "Caro... ni idea",
    },
    lunch: { from: "Mamá", text: "el domingo comemos en casa, vení 13 hs", time: "20:15" },
    groceries: { lines: ["pan", "leche", "yerba"], crossed: "pan" },
    card: {
      title: "RESUMEN TARJETA",
      period: "Cierre 10/12",
      rows: [
        ["Súper", "64.310,00"],
        ["Farmacia", "12.480,50"],
        ["Librería", "9.950,00"],
      ],
      total: "$ 86.740",
      due: "VENCE 28/12",
    },
    sube: ["sacar la", "SUBE"],
  },
  pause: "Pausar la animación",
  play: "Seguir con la animación",
  replay: "Ver la animación de nuevo",
  // Captura de la app de verdad, con datos de ejemplo.
  screen: {
    src: "/app/hoy-1170.webp",
    srcSet: "/app/hoy-780.webp 780w, /app/hoy-1170.webp 1170w",
    // Qué pedazo de la pantalla es cada papel: desde dónde y cuánto mide de alto.
    parts: [
      { item: "appointment", top: 160, height: 204 },
      { item: "exam", top: 429, height: 117 },
      { item: "mom", top: 546, height: 65 },
      { item: "bill", top: 611, height: 65 },
    ],
    alt: "La pantalla Hoy de Ynara. Arriba, lo próximo: dentista, mañana a las 19. Abajo, el día en orden: comprar pan, ya hecho; repasar para el parcial; llamar a mamá; pagar el gas.",
  },
} as const;

/**
 * Las cuatro pantallas de la app. Las capturas son de la app de verdad, con datos de ejemplo.
 * En `facts` va solo lo que la app ya hace: se revisó contra su código el 17/12/2026. En `ties`, a
 * qué parte de la captura se ata cada explicación, y solo si de verdad se ve: si cambia la captura,
 * hay que volver a medirlas.
 */
export const screens = {
  title: ["Cada cosa", "en su lugar."],
  items: [
    {
      name: "Hoy",
      text: "Abrís la app y ves todo lo de hoy junto: eventos, tareas y recordatorios.",
      facts: [
        "Lo próximo que tenés aparece arriba de todo.",
        "Si te queda un rato libre, te tira una idea para aprovecharlo.",
        "Si activás las notificaciones, te llegan al celu o a la compu.",
      ],
      screen: {
        src: "/app/hoy-1170.webp",
        srcSet: "/app/hoy-780.webp 780w, /app/hoy-1170.webp 1170w",
        alt: "La pantalla Hoy: lo próximo, el dentista mañana a las 19, y abajo el día en orden.",
      },
      ties: [
        { part: { x: 10, y: 160, w: 370, h: 169 }, to: 0 },
        { part: { x: 10, y: 438, w: 370, h: 90 }, to: 1 },
      ],
    },
    {
      name: "Chat",
      text: "Escribile como si fuera un WhatsApp. Ponés «dentista mañana a las 19» y te lo agenda.",
      facts: [
        "Si no tenés ganas de escribir, le hablás y te contesta hablando.",
        "Te toma la lección antes de un parcial o te ayuda a armar el finde.",
        "Y si tuviste un mal día, también le podés contar.",
      ],
      screen: {
        src: "/app/chat-1170.webp",
        srcSet: "/app/chat-780.webp 780w, /app/chat-1170.webp 1170w",
        alt: "El chat: «dentista mañana a las 19», y Ynara contesta que ya lo agendó.",
      },
      ties: [
        { part: { x: 156, y: 120, w: 222, h: 50 }, to: "text" },
        { part: { x: 286, y: 714, w: 42, h: 42 }, to: 0 },
      ],
    },
    {
      name: "Agenda",
      text: "Todo lo que tenés que hacer, con día y hora.",
      facts: [
        "La podés ver por día, por semana o por mes.",
        "Si usás Google Calendar, te trae lo que ya tenías ahí.",
        "Para anotar algo, escribís «dentista mañana 19 hs» y listo.",
      ],
      screen: {
        src: "/app/agenda-1170.webp",
        srcSet: "/app/agenda-780.webp 780w, /app/agenda-1170.webp 1170w",
        alt: "La agenda: la semana arriba y los recordatorios del martes 15.",
      },
      ties: [
        { part: { x: 10, y: 152, w: 370, h: 82 }, to: 0 },
        { part: { x: 10, y: 528, w: 370, h: 60 }, to: 2 },
      ],
    },
    {
      name: "Memoria",
      text: "Acá ves todo lo que sabe de vos y de dónde lo sacó.",
      facts: [
        "Se acuerda de cuánto calza tu papá, de qué días entrenás o de lo que le contaste ayer.",
        "Si algo está mal, lo corregís o lo borrás. Y si querés que deje de anotar, la pausás.",
        "Si para contestarte usó algo que le habías contado, te lo muestra.",
      ],
      screen: {
        src: "/app/memoria-1170.webp",
        srcSet: "/app/memoria-780.webp 780w, /app/memoria-1170.webp 1170w",
        alt: "La memoria: los recuerdos unidos por hilos y, abajo, uno elegido, «Papá calza 42».",
      },
      ties: [
        { part: { x: 10, y: 150, w: 370, h: 444 }, to: "text" },
        { part: { x: 6, y: 624, w: 146, h: 32 }, to: 0 },
      ],
    },
  ],
} as const;

/** Lo que le contás y cómo vuelve. Son las mismas cosas que están en la mesa de la portada. */
export const recall = {
  title: ["Ynara no", "pierde el hilo."],
  lead: "Le contás algo un lunes y el sábado, cuando te hace falta, se acuerda.",
  told: [
    { day: "Lunes", text: "papá calza 42" },
    { day: "Miércoles", text: "Sofi me recomendó La sustancia" },
    { day: "Jueves", text: "el parcial es en el aula 4" },
  ],
  ask: {
    day: "Sábado",
    question: "¿qué le regalo a papá?",
    answer: "Unas zapatillas. Calza 42, me lo contaste el lunes.",
    source: "Tenía a mano un recuerdo",
  },
} as const;

/**
 * Qué hace con lo que le contás. Cada frase sale de la política de privacidad publicada en la
 * app (la del 15/12/2026): si esa cambia, se revisan estas.
 */
export const yours = {
  // `cross` es lo que se ve cruzar el hilo: de un lado lo tuyo (`told`) y del otro lo que queda
  // (`kept`). Dice lo mismo que la frase y nada más. La primera ya la cuenta la franja.
  title: ["Lo que le contás", "es tuyo."],
  lead: "Para acordarse de las cosas, Ynara las tiene que guardar. Acá te contamos cómo lo hace.",
  items: [
    {
      name: "Tus charlas se guardan cifradas.",
      text: "O sea, en código, y uno distinto para cada persona. También los resúmenes y datos como cuánto calza tu papá.",
    },
    {
      name: "Los audios no se guardan.",
      text: "Si le hablás, lo pasa a texto y no se queda con el audio.",
      cross: { kind: "voice", kept: "¿qué tengo mañana?" },
    },
    {
      name: "La IA que usa es de otras empresas.",
      text: "De Anthropic, por ejemplo. Les pasa tu mensaje y lo que necesitan para contestarte, nada más.",
      cross: {
        kind: "some",
        told: [
          "¿qué le regalo a papá?",
          "papá calza 42",
          "Caro cumple el 19",
          "rindo en el aula 4",
        ],
        kept: ["¿qué le regalo a papá?", "papá calza 42"],
      },
    },
    {
      name: "No vendemos tus datos.",
      text: "Tampoco los usamos para hacer publicidad ni para entrenar una IA.",
      cross: { kind: "none", told: "papá calza 42" },
    },
    {
      name: "Te podés bajar todo.",
      text: "Tu perfil, la memoria, las charlas, la agenda y las tareas, en un archivo.",
      // El nombre es el del archivo de verdad.
      cross: {
        kind: "file",
        told: ["tu perfil", "la memoria", "las charlas", "la agenda", "las tareas"],
        kept: "ynara-account-export.json",
      },
    },
    {
      name: "Si borrás la cuenta, se borra todo.",
      text: "Lo hacés desde la app y es en el momento. No nos queda ninguna copia.",
      cross: { kind: "gone", told: "Borrar mi cuenta", kept: "«papá calza 42»" },
    },
  ],
  // La franja de arriba de las frases: cosas que ya se vieron en la mesa y en la memoria,
  // cortitas para que entren enteras de un lado del hilo. Solo cosas que le contás en una
  // charla: la agenda, las tareas y los recordatorios no llevan ese cifrado.
  band: {
    told: "Lo que le contás",
    kept: "Cómo queda guardado",
    said: ["papá calza 42", "mamá usa talle M", "Caro cumple el 19", "rindo en el aula 4"],
  },
  policy: {
    text: "Si querés el detalle, está todo en la",
    label: "política de privacidad",
    href: `${site.app}/privacidad`,
  },
} as const;

/** Entre las pantallas y la memoria. La respuesta es el título que sigue. */
export const bridge = {
  text: [
    "Tenés la agenda en una app, las notas en otra y el resto en la cabeza.",
    "Y claro, siempre se te pasa algo.",
  ],
} as const;

/**
 * Cuánto sale. Los números son los de la app (ADR-043, del 16/12/2026). El cobro
 * está hecho pero apagado: mientras siga así, Premium se cuenta pero no se ofrece.
 */
export const price = {
  title: ["Usarla", "es gratis."],
  lead: "Tenés todas las funciones sin pagar nada. Más adelante va a haber una versión paga, por si esta te queda corta.",
  plans: [
    {
      id: "free",
      name: "Gratis",
      amount: "$0",
      period: "para siempre",
      features: [
        "Todas las funciones",
        "Chat, voz, agenda y memoria",
        "Hay un límite de uso por día",
      ],
    },
    {
      id: "more",
      name: "Premium",
      amount: "$6.900",
      period: "por mes",
      features: [
        "Las mismas funciones",
        "Chateás el triple y tenés 90 minutos de voz por día",
        "Todavía no está disponible",
      ],
    },
  ],
} as const;

export const asks = {
  title: ["Preguntas", "sueltas."],
  more: { label: "¿Otra? Preguntame en la app.", href: site.app },
  // Contesta Ynara: habla ella, en primera persona.
  items: [
    {
      question: "¿Te tengo que descargar?",
      answer:
        "No, me abrís desde el navegador, en la compu o en el celu. Y si querés, me instalás y te quedo como una app más.",
    },
    {
      question: "¿Me tengo que hacer una cuenta?",
      answer: "Sí, así sé que sos vos y me acuerdo de lo tuyo. Entrás con Google o con tu mail.",
    },
    {
      question: "Ya uso Google Calendar, ¿me servís?",
      answer:
        "Sí. Lo conectás y tus eventos aparecen en mi agenda. Solo los leo: en Google no te cambio ni te borro nada.",
    },
    {
      question: "¿Y si te acordás mal de algo?",
      answer: "Entrás a Memoria y lo corregís o lo borrás. Ahí también ves de dónde lo saqué.",
    },
    {
      question: "¿Te puedo contar si ando mal?",
      answer:
        "Sí, contame. Eso sí, soy una IA: no reemplazo a la terapia ni a la gente que te quiere.",
    },
    {
      question: "¿Quién te hizo?",
      answer: "Estudiantes de Argentina. Soy su proyecto de tesis.",
    },
  ],
} as const;

/** El final, y el pie en el mismo lugar. */
export const closing = {
  // En compu va en un solo renglón, con el botón al lado.
  title: ["Dejá el lío", "acá."],
  cta: { label: "Abrir Ynara", href: site.app },
  lead: "Es gratis y la abrís desde el navegador, en la compu o en el celu.",
  qr: "Abrila en el celu",
  signoff: site.signoff,
  made: "© 2026 Ynara, hecha en Argentina",
} as const;

// Estos dos los usa la presentación (deck.ts).

export const problem = {
  problemLine: "Vivís entre ocho apps.",
  answerLine: "Ynara es una.",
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
} as const;

export const feel = {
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
  ],
} as const;
