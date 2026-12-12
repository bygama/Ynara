// Datos fijos de la demo. Las fechas son relativas a hoy para que la demo
// siempre se vea actual. Nada de esto sale del navegador.

export const MODES = [
  { id: "productividad", label: "Productividad", desc: "Agendar, recordar y cerrar pendientes", color: "#2f5aa6" },
  { id: "estudio", label: "Estudio", desc: "Explicar, planificar y repasar", color: "#434a82" },
  { id: "bienestar", label: "Bienestar", desc: "Bajar un cambio y pensar en voz alta", color: "#8165a3" },
  { id: "vida", label: "Vida", desc: "Charla cotidiana y recomendaciones", color: "#5c6fb3" },
  { id: "memoria", label: "Memoria", desc: "Lo que Ynara recuerda de vos", color: "#565f81" },
];
export const MODE = Object.fromEntries(MODES.map((m) => [m.id, m]));

/** Fecha relativa: `at(1, "19:00")` = mañana a las 19. */
export function at(days, time = "09:00") {
  const [hh, mm] = time.split(":").map(Number);
  const d = new Date();
  d.setDate(d.getDate() + days);
  d.setHours(hh, mm, 0, 0);
  return d.getTime();
}

/** Versión de la semilla. Si cambia, un estado guardado viejo toma los datos nuevos
    (se conservan la persona, los ajustes y el modo; ver state.js). */
export const SEED_VERSION = 3;

const dow = (days) => { const d = new Date(); d.setDate(d.getDate() + days); return d.getDay(); };

/* La semana tipo: trabaja en una agencia de diseño, cursa de noche (lunes,
   miércoles y jueves), escribe la tesis temprano, va a yoga los martes, juega al
   fútbol los viernes y los domingos almuerza en lo de su mamá con Sofi. */
function weekPlan(i) {
  const d = dow(i), out = [], ev = (time, title, dur, mode, place) => out.push({ id: `g${i}-${out.length}`, title, start: at(i, time), dur, mode, place });
  const weekday = d >= 1 && d <= 5;
  if (d === 1 || d === 3) ev("07:30", "Bloque de tesis: capítulo 3", 45, "estudio", "Casa");
  if (weekday) ev("09:30", "Standup de la agencia", 20, "productividad", "Meet");
  if (d === 1 || d === 3 || d === 4) ev("19:00", d === 4 ? "Taller de tesis" : "Clase de Estadística", 120, "estudio", d === 4 ? "Aula 112" : "Aula 204");
  if (d === 2) ev("18:30", "Yoga", 60, "bienestar", "Estudio Flor de Loto");
  if (d === 5) ev("20:00", "Fútbol 5 con el grupo de siempre", 90, "vida", "Cancha de Palermo");
  if (d === 6) ev("10:00", "Tesis: revisar y cerrar la semana", 90, "estudio", "Casa");
  if (d === 0) ev("13:00", "Almuerzo en lo de mamá", 150, "vida", "Villa Urquiza");
  return out;
}

export function seed() {
  const today = dow(0), weekend = today === 0 || today === 6;
  // Hoy: la semana tipo más lo propio del día (dos cosas quedan antes de media mañana).
  const todayExtra = weekend
    ? [
      { id: "e1", title: "Caminata por la costanera", start: at(0, "08:30"), dur: 45, mode: "bienestar", place: "Costanera Norte" },
      { id: "e2", title: "Desayuno con Juli", start: at(0, "09:30"), dur: 45, mode: "vida", place: "Café de la esquina" },
      today === 6 ? { id: "e3", title: "Almuerzo con Caro y Juli", start: at(0, "13:00"), dur: 90, mode: "vida", place: "Palermo" } : null,
      { id: "e4", title: "Repaso de Estadística: unidad 3", start: at(0, "15:30"), dur: 60, mode: "estudio", place: "Casa" },
      { id: "e5", title: "Feria de diseño con Caro", start: at(0, "17:30"), dur: 90, mode: "vida", place: "Centro Cultural Recoleta" },
      { id: "e6", title: "Cine con Juli", start: at(0, "21:00"), dur: 120, mode: "vida", place: "Cine Lorca" },
    ]
    : [
      { id: "e1", title: "Repaso de la unidad 2", start: at(0, "08:00"), dur: 45, mode: "estudio", place: "Casa" },
      { id: "e2", title: "Reunión con el cliente: propuesta", start: at(0, "11:00"), dur: 60, mode: "productividad", place: "Oficina" },
      { id: "e3", title: "Almuerzo con Caro", start: at(0, "13:00"), dur: 60, mode: "productividad", place: "Bodegón de la esquina" },
      { id: "e4", title: "Revisión de piezas con el equipo", start: at(0, "16:00"), dur: 45, mode: "productividad", place: "Oficina" },
      { id: "e6", title: "Llamada con Sofi", start: at(0, "21:30"), dur: 20, mode: "vida" },
    ];
  const events = [...weekPlan(0), ...todayExtra.filter(Boolean)];
  for (let i = 1; i <= 15; i++) events.push(...weekPlan(i));
  // Lo puntual de las próximas dos semanas.
  events.push(
    { id: "e7", title: "Entrega del informe mensual", start: at(1, "10:00"), dur: 30, mode: "productividad", place: "Agencia" },
    { id: "e8", title: "Cumple de Sofi", start: at(3, "21:00"), dur: 180, mode: "vida", place: "Lo de Sofi" },
    { id: "e9", title: "Parcial de Estadística", start: at(5, "14:00"), dur: 120, mode: "estudio", place: "Aula Magna" },
    { id: "e10", title: "Turno con la médica clínica", start: at(7, "08:30"), dur: 30, mode: "bienestar", place: "Centro médico Belgrano" },
    { id: "e11", title: "Reunión de tesis con la profesora Ruiz", start: at(9, "17:00"), dur: 60, mode: "estudio", place: "Facultad" },
    { id: "e12", title: "Entrega de piezas a la librería", start: at(10, "12:00"), dur: 30, mode: "productividad", place: "Agencia" },
    { id: "e13", title: "Cena con Caro", start: at(12, "21:00"), dur: 120, mode: "vida", place: "San Telmo" },
  );
  events.sort((a, b) => a.start - b.start);

  return {
    seedVersion: SEED_VERSION,
    user: { name: "Mateo", onboarded: false, interests: ["productividad", "estudio", "memoria"] },
    settings: { v5: true, modeAuto: true, theme: "light", field: "media", textSize: "md", motion: "auto", voice: "", rate: 1, handsFree: true, speakReplies: false, memoryPaused: false, sounds: false, style: "minimal" },
    mode: "productividad",
    events,
    tasks: [
      { id: "t1", title: "Cerrar la propuesta del cliente", due: at(0, "11:00"), done: false, mode: "productividad", top: true },
      { id: "t2", title: "Repasar la unidad 3 de Estadística", due: at(0, "15:00"), done: false, mode: "estudio" },
      { id: "t3", title: "Responder el mail de la facultad", due: at(0, "18:00"), done: true, mode: "productividad" },
      { id: "t4", title: "Comprar el regalo de Sofi", due: at(2, "12:00"), done: false, mode: "vida" },
      { id: "t5", title: "Pagar la tarjeta", due: at(-1, "18:00"), done: false, mode: "productividad" },
      { id: "t6", title: "Pedir turno con la médica", due: at(-2, "10:00"), done: true, mode: "bienestar" },
      { id: "t7", title: "Reservar la cancha del viernes", due: at(0, "12:00"), done: false, mode: "vida" },
      { id: "t8", title: "Armar el resumen de la unidad 4", due: at(3, "09:00"), done: false, mode: "estudio" },
      { id: "t9", title: "Mandarle el capítulo 3 a la profesora Ruiz", due: at(6, "18:00"), done: false, mode: "estudio" },
      { id: "t10", title: "Actualizar el portfolio", due: at(9, "10:00"), done: false, mode: "productividad" },
    ],
    reminders: [
      weekend
        ? { id: "r1", text: "Llevar el abrigo, que refresca a la noche", when: at(0, "10:30"), done: false }
        : { id: "r1", text: "Llevar la notebook cargada a la reunión", when: at(0, "10:30"), done: false },
      { id: "r3", text: "Mirar opciones de regalo para Sofi", when: at(0, "18:30"), done: false },
      { id: "r4", text: "Cortar pantallas: mañana arrancás temprano", when: at(0, "22:45"), done: false },
      { id: "r2", text: "Pagar la cuota de yoga", when: at(1, "09:00"), done: false },
      { id: "r5", text: "Llevar la calculadora al parcial", when: at(5, "12:30"), done: false },
      { id: "r6", text: "Confirmar el turno con la médica", when: at(6, "10:00"), done: false },
    ],
    memories: [
      { id: "m1", type: "hecho", mode: "productividad", date: at(-34), text: "Trabajás en diseño en una agencia y cursás de noche.", source: "Me contaste que salís de la agencia a las 18 y cursás tres veces por semana.", chat: "Primera charla" },
      { id: "m2", type: "hecho", mode: "estudio", date: at(-12), text: "Estás escribiendo la tesis y decidiste arrancar por el capítulo 3.", source: "Dijiste: «arranco por el capítulo 3, que es el que tengo más claro».", chat: "Plan para la tesis" },
      { id: "m3", type: "momento", mode: "estudio", date: at(-12), text: "La tesis venía trabada. Armamos un plan de tres bloques por semana.", source: "Resumen de la conversación «Plan para la tesis».", chat: "Plan para la tesis" },
      { id: "m4", type: "costumbre", mode: "estudio", date: at(-20), text: "Rendís mejor a la mañana: lo que repasás después de las 22 no te queda.", source: "Lo fui notando: las tres veces que estudiaste de noche lo dejaste a la media hora.", chat: "Semana de parciales" },
      { id: "m5", type: "costumbre", mode: "productividad", date: at(-28), text: "Preferís respuestas cortas y directas.", source: "Me pediste: «decímelo corto, sin vueltas».", chat: "Primera charla" },
      { id: "m6", type: "hecho", mode: "vida", date: at(-25), text: "Tu hermana se llama Sofi y cumple años esta semana.", source: "Me pediste que te avisara para comprarle un regalo.", chat: "Regalo para Sofi" },
      { id: "m7", type: "costumbre", mode: "vida", date: at(-18), text: "Los viernes jugás al fútbol con tus amigas y amigos de siempre.", source: "Lo agendaste cuatro viernes seguidos.", chat: "Cosas de la semana" },
      { id: "m8", type: "momento", mode: "productividad", date: at(-7), text: "Cerraste la entrega del cliente dos días antes de la fecha.", source: "Resumen de la conversación «Entrega del cliente».", chat: "Entrega del cliente" },
      { id: "m9", type: "momento", mode: "bienestar", date: at(-4), sensitive: true, text: "Venías durmiendo poco y sin energía. Quedamos en cortar pantallas a las 23.", source: "Resumen de una charla en modo Bienestar. Marcado como sensible: se borra solo a los 180 días.", chat: "Semana pesada" },
      { id: "m10", type: "hecho", mode: "estudio", date: at(-3), text: "El parcial de Estadística cubre las unidades 2, 3 y 4.", source: "Me lo dictaste después de la clase.", chat: "Semana de parciales" },
      { id: "m11", type: "hecho", mode: "productividad", date: at(-30), text: "En la agencia tu jefa es Caro, y el cliente grande del año es una cadena de librerías.", source: "Me lo contaste cuando armamos la propuesta.", chat: "Entrega del cliente" },
      { id: "m12", type: "costumbre", mode: "productividad", date: at(-22), text: "En la agencia hay standup todos los días hábiles a las 9:30, por Meet.", source: "Lo fui notando en tu agenda.", chat: "Cosas de la semana" },
      { id: "m13", type: "hecho", mode: "estudio", date: at(-16), text: "Tu directora de tesis es la profesora Ruiz y se juntan cada dos semanas.", source: "Me lo dijiste cuando agendamos la reunión de avance.", chat: "Plan para la tesis" },
      { id: "m14", type: "momento", mode: "estudio", date: at(-5), text: "Cerraste el primer borrador del capítulo 3 de la tesis un día antes de lo planeado.", source: "Resumen de la conversación «Plan para la tesis».", chat: "Plan para la tesis" },
      { id: "m15", type: "costumbre", mode: "bienestar", date: at(-26), text: "Los martes vas a yoga de noche: después dormís mejor.", source: "Lo fui notando: los martes te acostás más temprano.", chat: "Semana pesada" },
      { id: "m16", type: "hecho", mode: "bienestar", date: at(-9), text: "Dormís mejor si cenás antes de las 21.", source: "Me lo dijiste después de una semana de cenas tarde.", chat: "Semana pesada" },
      { id: "m17", type: "momento", mode: "vida", date: at(-14), text: "Fuiste al cumple de tu amiga Juli y te reencontraste con gente de la facu.", source: "Resumen de la conversación «Ideas para el finde».", chat: "Ideas para el finde" },
      { id: "m18", type: "hecho", mode: "vida", date: at(-40), text: "Los domingos almorzás en lo de tu mamá con tu hermana Sofi.", source: "Me lo contaste para que no te agende nada al mediodía.", chat: "Primera charla" },
      { id: "m19", type: "momento", mode: "estudio", date: at(-45), text: "Aprobaste el primer parcial de Estadística con un 8.", source: "Me lo contaste a la salida del parcial.", chat: "Semana de parciales" },
      { id: "m20", type: "costumbre", mode: "productividad", date: at(-11), text: "Cuando una entrega se complica, preferís partirla en tareas chicas.", source: "Lo fui notando en cómo armás los pendientes.", chat: "Entrega del cliente" },
    ],
    chats: [
      {
        id: "c1", title: "Plan para la tesis", mode: "estudio", updated: at(-5, "20:10"),
        messages: [
          { id: "x1", role: "user", text: "La tesis no me sale, no sé por dónde arrancar." },
          { id: "x2", role: "ai", mode: "estudio", text: "Arranquemos por lo que ya tenés claro. ¿Qué capítulo podrías explicarme hoy sin mirar apuntes?" },
          { id: "x3", role: "user", text: "El 3, el del relevamiento." },
          { id: "x4", role: "ai", mode: "estudio", text: "Entonces empezamos por el 3. Te propongo tres bloques por semana:\n- **Lunes** 45 minutos: estructura y títulos\n- **Miércoles** 45 minutos: primer borrador de una sección\n- **Sábado** a la mañana: revisar y cerrar\n\nProbá el primero y me contás cómo te fue.", cites: ["m2"] },
          { id: "x5", role: "user", text: "Ya tengo el borrador del 3. Lo terminé ayer." },
          { id: "x6", role: "ai", mode: "estudio", text: "Un día antes de lo planeado. Antes de mandárselo a la profesora Ruiz, dale una vuelta el sábado con el bloque de revisión.", cites: ["m13", "m14"] },
        ],
      },
      {
        id: "c2", title: "Semana de parciales", mode: "estudio", updated: at(-3, "19:30"),
        messages: [
          { id: "y1", role: "user", text: "El parcial de Estadística entra unidades 2, 3 y 4." },
          { id: "y2", role: "ai", mode: "estudio", text: "Anotado. Como rendís mejor a la mañana, te conviene repasar la 3 antes de ir a la agencia.", cites: ["m4", "m10"] },
          { id: "y3", role: "user", text: "¿Y la 4? Es la que menos entiendo." },
          { id: "y4", role: "ai", mode: "estudio", text: "La dejamos para el miércoles: armás el resumen el martes y el miércoles hacés ejercicios. El primer parcial lo aprobaste con 8, venís bien.", cites: ["m19"] },
        ],
      },
      {
        id: "c3", title: "Entrega del cliente", mode: "productividad", updated: at(-7, "17:40"),
        messages: [
          { id: "z1", role: "user", text: "Caro quiere la propuesta para la librería antes del viernes y no llego." },
          { id: "z2", role: "ai", mode: "productividad", text: "La partimos en tres:\n- **Hoy** las referencias\n- **Mañana** los dos caminos de diseño\n- **Jueves** la presentación\n\nAsí el viernes solo la mandás.", cites: ["m11", "m20"] },
          { id: "z3", role: "user", text: "Listo, la mandé el miércoles." },
          { id: "z4", role: "ai", mode: "productividad", text: "Dos días antes. Lo guardo: te sirve partir así cuando se complica." },
        ],
      },
      {
        id: "c4", title: "Semana pesada", mode: "bienestar", updated: at(-4, "23:05"),
        messages: [
          { id: "w1", role: "user", text: "Estoy durmiendo re poco y no rindo en nada." },
          { id: "w2", role: "ai", mode: "bienestar", text: "Te escucho. ¿Qué está pasando a la noche, cuando te vas a dormir?" },
          { id: "w3", role: "user", text: "Me quedo con el celu hasta cualquier hora." },
          { id: "w4", role: "ai", mode: "bienestar", text: "Probemos algo chico: cortar pantallas a las 23 esta semana. Los martes, después de yoga, ya te pasa solo.", cites: ["m15"] },
        ],
      },
      {
        id: "c5", title: "Regalo para Sofi", mode: "vida", updated: at(-2, "21:15"),
        messages: [
          { id: "v1", role: "user", text: "Se viene el cumple de Sofi y no tengo idea qué regalarle." },
          { id: "v2", role: "ai", mode: "vida", text: "¿Qué anda haciendo ahora? Si me contás en qué está, afino.", cites: ["m6"] },
          { id: "v3", role: "user", text: "Arrancó cerámica y vive escuchando podcasts." },
          { id: "v4", role: "ai", mode: "vida", text: "Dos ideas: un set de herramientas de modelado o unos auriculares inalámbricos. Te dejo el pendiente para el lunes y un recordatorio para mirar opciones." },
        ],
      },
      {
        id: "c6", title: "Cosas de la semana", mode: "productividad", updated: at(-6, "08:50"),
        messages: [
          { id: "u1", role: "user", text: "¿Cómo viene mi semana?" },
          { id: "u2", role: "ai", mode: "productividad", text: "Cargada pero ordenada: standup todos los días, clases lunes, miércoles y jueves, yoga el martes y fútbol el viernes.", cites: ["m7", "m12"] },
          { id: "u3", role: "user", text: "Reservame la cancha para el viernes." },
          { id: "u4", role: "ai", mode: "productividad", text: "Te lo dejé como pendiente para hoy: la reserva la tenés que hacer vos en la app de la cancha." },
        ],
      },
      {
        id: "c7", title: "Ideas para el finde", mode: "vida", updated: at(-14, "12:30"),
        messages: [
          { id: "q1", role: "user", text: "¿Qué hago el finde? No quiero pasarlo entero en casa." },
          { id: "q2", role: "ai", mode: "vida", text: "El sábado está el cumple de Juli. El domingo, el almuerzo en lo de tu mamá; a la tarde podés caminar por la costanera.", cites: ["m18"] },
          { id: "q3", role: "user", text: "Fui al cumple, estuvo buenísimo. Vi gente de la facu que no veía hace años." },
          { id: "q4", role: "ai", mode: "vida", text: "Qué bueno. Si querés, te recuerdo escribirles la semana que viene." },
        ],
      },
      {
        id: "c8", title: "Primera charla", mode: "productividad", updated: at(-40, "22:00"),
        messages: [
          { id: "p1", role: "user", text: "Hola. Trabajo en una agencia y estudio de noche, quiero ordenarme." },
          { id: "p2", role: "ai", mode: "productividad", text: "Hola. Empecemos por lo fijo: ¿qué días cursás y a qué hora salís de la agencia?" },
          { id: "p3", role: "user", text: "Salgo a las 18 y curso lunes, miércoles y jueves. Ah, y decímelo corto, sin vueltas." },
          { id: "p4", role: "ai", mode: "productividad", text: "Anotado. Te armo la semana con eso y las respuestas, cortas." },
        ],
      },
    ],
    activeChat: null,
    nudge: weekend
      ? { id: "n1", kind: "Anticipación", text: "Tenés una hora libre después del desayuno. ¿Te la bloqueo para revisar el capítulo 3?", yes: "Sí, bloquealo", no: "Ahora no", state: "open" }
      : { id: "n1", kind: "Anticipación", text: "Tenés 90 minutos libres antes de la reunión de las 11. ¿Bloqueo ese rato para cerrar la propuesta?", yes: "Sí, bloquealo", no: "Ahora no", state: "open" },
    suggestions: [
      { id: "s1", mode: "estudio", text: "Armar el repaso de la unidad 3 para hoy", prompt: "Armame un plan de estudio para la unidad 3 de Estadística" },
      { id: "s2", mode: "vida", text: "Elegir el regalo de Sofi antes del cumple", prompt: "Recomendame un regalo para mi hermana Sofi" },
      { id: "s3", mode: "memoria", text: "Ver qué recordás de la tesis", prompt: "¿Qué te conté sobre la tesis?" },
    ],
  };
}

export const PROMPTS = [
  { mode: "productividad", label: "Organizar", text: "¿Cómo viene mi día?" },
  { mode: "productividad", label: "Agendar", text: "Agendame dentista mañana a las 7 de la tarde" },
  { mode: "estudio", label: "Estudiar", text: "Armame un plan de estudio para el parcial" },
  { mode: "memoria", label: "Recordar", text: "¿Qué te conté sobre la tesis?" },
  { mode: "bienestar", label: "Bajar un cambio", text: "Hoy no doy más" },
  { mode: "vida", label: "Charlar", text: "Recomendame una serie para el finde" },
];

/** Guion de la demo guiada del modo voz (para mostrar sin micrófono). */
export const GUIDED = [
  "¿Cómo viene mi día?",
  "Agendame dentista mañana a las siete de la tarde",
  "Acordate que la defensa de la tesis es en diciembre",
  "¿Qué te conté sobre la tesis?",
  "Hoy no doy más",
];
