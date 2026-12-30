/**
 * La guía de uso (diseño nuevo): cuatro pantallas con lo que se le puede pedir a Ynara.
 * Cada una, una frase, una bajada y algo para decirle. Solo lo que la web hace hoy:
 *  - La voz puede estar apagada (navegador o backend): no se dice cómo abrirla.
 *  - Un aviso se promete solo si este dispositivo lo va a recibir (DESIGN.md §8, Vos), y
 *    acá no se sabe: «si los prendés», nunca «te aviso».
 *  - Memoria: «Corregir» y «Olvidar» son los verbos de la hoja del recuerdo.
 *  - Modos: el selector vive en el campo donde se escribe (y en el compositor del chat).
 *    Agenda, recordatorios y tareas son tools de Productividad (`ynara.config.json`);
 *    Estudio, Bienestar y Vida conversan: lo aclara la última pantalla.
 */
export type GuideSlide = {
  id: string;
  title: string;
  sub: string;
  /**
   * Algo para decirle a Ynara, sin las comillas. Es el que muestra la miniatura (la
   * burbuja o la fila del selector); al lector de pantalla se le dice en el texto.
   */
  example: string;
  /** Más para decirle: tarjetas chicas desde 900 px (no se tocan: no hay chat acá). */
  more: readonly string[];
};

export const GUIDE_SLIDES: readonly GuideSlide[] = [
  {
    id: "hablar",
    title: "Hablame como quieras",
    sub: "Por escrito o con la voz, como te quede cómodo.",
    example: "Recordame llamar a mamá mañana a las 18.",
    more: ["El jueves tengo turno con el dentista a las 10.", "Contame algo para arrancar el día."],
  },
  {
    id: "dia",
    title: "Ordeno tu día",
    sub: "Recordatorios, tareas y agenda, con avisos en el celu o la compu, si los prendés.",
    example: "¿Qué tengo hoy?",
    more: ["Agendame el cumple de Juli el sábado.", "¿Qué tengo esta semana?"],
  },
  {
    id: "memoria",
    title: "Me acuerdo de vos",
    sub: "En Productividad aprendo de lo que charlamos; en Memoria ves lo que guardo y podés olvidarlo cuando quieras.",
    example: "Acordate de que los martes tengo fútbol.",
    more: ["¿Qué sabés de mí?", "¿Qué te conté de la facu?"],
  },
  {
    id: "modos",
    title: "Tenés modos",
    sub: "Agendo y me acuerdo en Productividad; en los demás, charlamos. Lo elegís donde escribís.",
    example: "Ayudame a repasar para el parcial de biología.",
    more: ["Necesito desahogarme un rato.", "Ayudame a ordenar ideas para un ensayo."],
  },
] as const;

export const GUIDE_COPY = {
  /** Nombre de la guía: la hoja de Vos y el carrusel para el lector de pantalla. */
  title: "Cómo usar Ynara",
  next: "Siguiente",
  skip: "Saltar",
  /** Nombre de las rayitas para el lector de pantalla. */
  tabs: "Pantallas de la guía",
  /** Lo que va antes del ejemplo, para el lector de pantalla. */
  try: "Por ejemplo:",
  /** Nombre de las tarjetas de ejemplos para el lector de pantalla. */
  more: "Más para decirme",
} as const;
