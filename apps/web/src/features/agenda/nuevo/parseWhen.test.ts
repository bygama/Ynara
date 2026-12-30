import { describe, expect, it } from "vitest";
import { parseWhen, titleFrom } from "./parseWhen";

// Domingo 13 de diciembre de 2026, 10:00 locales.
const now = new Date(2026, 11, 13, 10, 0);

const parse = (text: string) => {
  const w = parseWhen(text, now);
  return { date: w.date, title: titleFrom(text, w.used) };
};

describe("alta en lenguaje natural", () => {
  it("«dentista mañana 19 hs»", () => {
    const { date, title } = parse("dentista mañana 19 hs");
    expect(date).toEqual(new Date(2026, 11, 14, 19, 0));
    expect(title).toBe("Dentista");
  });

  it("«de la mañana» no se lee como «mañana»", () => {
    const { date, title } = parse("gimnasio el martes a las 8 de la mañana");
    expect(date).toEqual(new Date(2026, 11, 15, 8, 0));
    expect(title).toBe("Gimnasio");
  });

  it("horas con palabras y «y media»", () => {
    expect(parse("reunión el viernes a las diez y media").date).toEqual(
      new Date(2026, 11, 18, 10, 30),
    );
  });

  it("«a las 7» sin aclarar es a la tarde", () => {
    expect(parse("cena hoy a las 7").date).toEqual(new Date(2026, 11, 13, 19, 0));
  });

  it("«esta noche» sin hora va a las 21", () => {
    const { date, title } = parse("llamar a Sofi esta noche");
    expect(date).toEqual(new Date(2026, 11, 13, 21, 0));
    expect(title).toBe("Llamar a Sofi");
  });

  it("solo la hora, si ya pasó hoy, es mañana", () => {
    expect(parse("café 9:30").date).toEqual(new Date(2026, 11, 14, 9, 30));
  });

  it("un número de día: este mes o el que viene", () => {
    expect(parse("turno médico el 28 10 hs").date).toEqual(new Date(2026, 11, 28, 10, 0));
    expect(parse("pagar el alquiler el 5").date).toEqual(new Date(2027, 0, 5, 9, 0));
  });

  it("«esta noche/tarde a las N» es hoy, a la tarde o la noche", () => {
    expect(parse("cena esta noche a las 9").date).toEqual(new Date(2026, 11, 13, 21, 0));
    expect(parse("café esta tarde a las 8").date).toEqual(new Date(2026, 11, 13, 20, 0));
    expect(parse("cena esta noche a las 9").title).toBe("Cena");
  });

  it("«las 12 de la noche» es la medianoche, no el mediodía", () => {
    expect(parse("salir a las 12 de la noche").date).toEqual(new Date(2026, 11, 14, 0, 0));
    expect(parse("viaje el viernes a las 12 de la noche").date).toEqual(
      new Date(2026, 11, 19, 0, 0),
    );
  });

  it("un día que el mes no tiene no salta al 1", () => {
    // 13 de noviembre: «el 31» es el 31 de diciembre, no el 1 de diciembre.
    const nov = new Date(2026, 10, 13, 10, 0);
    const w = parseWhen("fiesta el 31 22 hs", nov);
    expect(w.date).toEqual(new Date(2026, 11, 31, 22, 0));
    expect(parseWhen("algo el 40", nov).date).toBeNull();
  });

  it("sin día ni hora no entiende", () => {
    expect(parse("comprar pan").date).toBeNull();
    expect(parse("algo a las 25:00").date).toBeNull();
  });
});

/** Año, mes (1 a 12), día, hora y minuto locales. */
const at = (y: number, mo: number, d: number, h = 9, mi = 0) => new Date(y, mo - 1, d, h, mi);

type Case = [text: string, date: Date, title: string, read: "día" | "hora" | "día y hora"];

const check = (cases: Case[], base = now) =>
  it.each(cases)("«%s»", (text, date, title, read) => {
    const w = parseWhen(text, base);
    expect(w.date).toEqual(date);
    expect(titleFrom(text, w.used)).toBe(title);
    expect([w.hasDay, w.hasTime]).toEqual([read !== "hora", read !== "día"]);
  });

describe("fechas con mes", () => {
  check([
    ["Dentista el 15 de marzo", at(2027, 3, 15), "Dentista", "día"],
    ["Dentista el 15 de marzo a las 10", at(2027, 3, 15, 10), "Dentista", "día y hora"],
    ["dentista el 15 de mar. 10 hs", at(2027, 3, 15, 10), "Dentista", "día y hora"],
    ["dentista 15 marzo", at(2027, 3, 15), "Dentista", "día"],
    ["congreso 3 de setiembre de 2028", at(2028, 9, 3), "Congreso", "día"],
    ["congreso el 3 de set", at(2027, 9, 3), "Congreso", "día"],
    ["acto el 1° de mayo", at(2027, 5, 1), "Acto", "día"],
    ["acto el primero de mayo", at(2027, 5, 1), "Acto", "día"],
    ["turno para el lunes 15 de marzo con Ana", at(2027, 3, 15), "Turno con Ana", "día"],
    ["la reunión del 15 de marzo con Ana", at(2027, 3, 15), "La reunión con Ana", "día"],
    ["turno el 15 de marzo, 10 hs, con Ana", at(2027, 3, 15, 10), "Turno, con Ana", "día y hora"],
    ["15 de marzo, dentista", at(2027, 3, 15), "Dentista", "día"],
    ["Navidad 25 de diciembre 20:30", at(2026, 12, 25, 20, 30), "Navidad", "día y hora"],
    // Hoy sigue siendo hoy; ayer es el año que viene.
    ["brindis el 13 de diciembre 21 hs", at(2026, 12, 13, 21), "Brindis", "día y hora"],
    ["brindis el 12 de diciembre", at(2027, 12, 12), "Brindis", "día"],
    ["año bisiesto el 29 de febrero", at(2028, 2, 29), "Año bisiesto", "día"],
  ]);
});

describe("fechas con números, siempre día y mes", () => {
  check([
    ["dentista 15/3 a las 10", at(2027, 3, 15, 10), "Dentista", "día y hora"],
    ["pagar el 3/4", at(2027, 4, 3), "Pagar", "día"],
    ["pagar el 03/04/2028", at(2028, 4, 3), "Pagar", "día"],
    ["pagar 3/4/27", at(2027, 4, 3), "Pagar", "día"],
    ["dentista 15-3", at(2027, 3, 15), "Dentista", "día"],
    ["dentista el 5-6 10 hs", at(2027, 6, 5, 10), "Dentista", "día y hora"],
    ["dentista 15-3-2027", at(2027, 3, 15), "Dentista", "día"],
    ["dentista el lunes 15/3 19:30", at(2027, 3, 15, 19, 30), "Dentista", "día y hora"],
    ["dentista el 15 del 3 a las 10", at(2027, 3, 15, 10), "Dentista", "día y hora"],
    ["dentista el 24/7", at(2027, 7, 24), "Dentista", "día"],
    ["leer capítulo 3/4 el 15/3", at(2027, 3, 15), "Leer capítulo 3/4", "día"],
  ]);
});

describe("tiempos relativos", () => {
  check([
    ["llamar en 2 horas", at(2026, 12, 13, 12), "Llamar", "día y hora"],
    ["llamar en dos hs", at(2026, 12, 13, 12), "Llamar", "día y hora"],
    ["llamar en 20 minutos", at(2026, 12, 13, 10, 20), "Llamar", "día y hora"],
    ["llamar en media hora", at(2026, 12, 13, 10, 30), "Llamar", "día y hora"],
    ["llamar en una hora y media", at(2026, 12, 13, 11, 30), "Llamar", "día y hora"],
    ["llamar dentro de 1 hora y 15 minutos", at(2026, 12, 13, 11, 15), "Llamar", "día y hora"],
    ["llamar a Ana en 3 días", at(2026, 12, 16), "Llamar a Ana", "día"],
    ["control en 3 semanas a las 10", at(2027, 1, 3, 10), "Control", "día y hora"],
    ["control en una semana", at(2026, 12, 20), "Control", "día"],
  ]);

  describe("con cruce de medianoche, de mes y de año", () => {
    check(
      [
        ["llamar en 2 horas", at(2027, 1, 1, 1, 30), "Llamar", "día y hora"],
        ["brindis mañana", at(2027, 1, 1), "Brindis", "día"],
        ["brindis pasado mañana", at(2027, 1, 2), "Brindis", "día"],
        ["llamar en 3 días", at(2027, 1, 3), "Llamar", "día"],
        ["brindis a medianoche", at(2027, 1, 1, 0), "Brindis", "hora"],
        ["dentista el 31/12", at(2026, 12, 31), "Dentista", "día"],
        ["dentista el 1/1", at(2027, 1, 1), "Dentista", "día"],
        ["dentista el 30", at(2027, 1, 30), "Dentista", "día"],
      ],
      at(2026, 12, 31, 23, 30),
    );
  });

  describe("a fin de febrero", () => {
    check(
      [
        ["pagar mañana", at(2027, 3, 1), "Pagar", "día"],
        ["pagar el 30", at(2027, 3, 30), "Pagar", "día"],
        ["pagar el 27/2", at(2028, 2, 27), "Pagar", "día"],
      ],
      at(2027, 2, 28, 12),
    );
  });
});

describe("días", () => {
  check([
    ["cena mañana a la noche", at(2026, 12, 14, 21), "Cena", "día y hora"],
    ["correr mañana a la mañana", at(2026, 12, 14, 9), "Correr", "día y hora"],
    ["correr el viernes de mañana", at(2026, 12, 18, 9), "Correr", "día y hora"],
    ["cena hoy a la tarde", at(2026, 12, 13, 16), "Cena", "día y hora"],
    ["cena este viernes", at(2026, 12, 18), "Cena", "día"],
    ["cena el viernes que viene a las 21", at(2026, 12, 18, 21), "Cena", "día y hora"],
    ["cena el próximo viernes con Ana", at(2026, 12, 18), "Cena con Ana", "día"],
    // Domingo: el viernes «de la semana que viene» es el de la semana que empieza mañana.
    ["cena el viernes de la semana que viene", at(2026, 12, 18), "Cena", "día"],
    ["cena el viernes 18 a las 21", at(2026, 12, 18, 21), "Cena", "día y hora"],
    ["cena el 18 a las 21:30", at(2026, 12, 18, 21, 30), "Cena", "día y hora"],
    ["cena el viernes 15 de enero", at(2027, 1, 15), "Cena", "día"],
    ["pagar el 15", at(2026, 12, 15), "Pagar", "día"],
    ["entregar tp antes del viernes", at(2026, 12, 18), "Entregar tp", "día"],
    ["pagar el alquiler el 5 de cada mes", at(2027, 1, 5), "Pagar el alquiler de cada mes", "día"],
    ["pagar el 15 del mes que viene", at(2027, 1, 15), "Pagar", "día"],
    ["yoga todos los lunes a las 19", at(2026, 12, 14, 19), "Yoga todos los lunes", "día y hora"],
    [
      "yoga de lunes a viernes a las 19",
      at(2026, 12, 14, 19),
      "Yoga de lunes a viernes",
      "día y hora",
    ],
  ]);

  it("«de la semana que viene» no es el de esta semana", () => {
    const monday = at(2026, 12, 14, 10);
    expect(parseWhen("cena el viernes de la semana que viene", monday).date).toEqual(
      at(2026, 12, 25),
    );
    expect(parseWhen("cena el viernes que viene", monday).date).toEqual(at(2026, 12, 18));
  });
});

describe("horas", () => {
  check([
    ["cena 19 hs", at(2026, 12, 13, 19), "Cena", "hora"],
    ["cena 0:30", at(2026, 12, 14, 0, 30), "Cena", "hora"],
    ["cena 19:30", at(2026, 12, 13, 19, 30), "Cena", "hora"],
    ["cena a las 19.30", at(2026, 12, 13, 19, 30), "Cena", "hora"],
    ["cena mañana 19 horas", at(2026, 12, 14, 19), "Cena", "día y hora"],
    ["correr 07:30", at(2026, 12, 14, 7, 30), "Correr", "hora"],
    ["merienda 7 y media", at(2026, 12, 13, 19, 30), "Merienda", "hora"],
    ["merienda 7 de la tarde", at(2026, 12, 13, 19), "Merienda", "hora"],
    ["correr 7 y media de la mañana", at(2026, 12, 14, 7, 30), "Correr", "hora"],
    ["cena a eso de las 9 de la noche", at(2026, 12, 13, 21), "Cena", "hora"],
    ["salir a las 8 menos cuarto", at(2026, 12, 14, 7, 45), "Salir", "hora"],
    ["vuelo a las 3 de la madrugada", at(2026, 12, 14, 3), "Vuelo", "hora"],
    ["almuerzo mañana al mediodía", at(2026, 12, 14, 12), "Almuerzo", "día y hora"],
    ["almuerzo a la 1 del mediodía", at(2026, 12, 13, 13), "Almuerzo", "hora"],
    ["brindis el viernes a la medianoche", at(2026, 12, 19, 0), "Brindis", "día y hora"],
    ["cumple hoy a las 12 de la noche", at(2026, 12, 14, 0), "Cumple", "día y hora"],
  ]);
});

describe("rangos y duración", () => {
  it.each<[string, Date, number, string]>([
    ["reunión mañana de 10 a 12", at(2026, 12, 14, 10), 120, "Reunión"],
    ["reunión de 10 a 12 con Ana", at(2026, 12, 14, 10), 120, "Reunión con Ana"],
    ["reunión el 15/3 de 10:30 a 12", at(2027, 3, 15, 10, 30), 90, "Reunión"],
    ["reunión el 15 de 10 a 12", at(2026, 12, 15, 10), 120, "Reunión"],
    ["reunión 10-12 hs", at(2026, 12, 14, 10), 120, "Reunión"],
    ["clase desde las 14 hasta las 15:30", at(2026, 12, 13, 14), 90, "Clase"],
    ["clase de 2 a 4", at(2026, 12, 13, 14), 120, "Clase"],
    ["trabajo de 07 a 09", at(2026, 12, 14, 7), 120, "Trabajo"],
    ["trabajo de 9 a 18", at(2026, 12, 14, 9), 540, "Trabajo"],
    ["trabajo mañana de 7 a 15", at(2026, 12, 14, 7), 480, "Trabajo"],
    ["clase de 11 a 3 de la tarde", at(2026, 12, 13, 11), 240, "Clase"],
    ["guardia de 11 de la mañana a 3 de la tarde", at(2026, 12, 13, 11), 240, "Guardia"],
    ["cena de 9 a 11 de la noche", at(2026, 12, 13, 21), 120, "Cena"],
    ["fiesta el viernes de 22 a 2", at(2026, 12, 18, 22), 240, "Fiesta"],
    ["reunión mañana a las 10 por 2 horas", at(2026, 12, 14, 10), 120, "Reunión"],
    ["reunión mañana a las 10 por una hora y media", at(2026, 12, 14, 10), 90, "Reunión"],
    ["llamada en 2 horas por 45 minutos", at(2026, 12, 13, 12), 45, "Llamada"],
  ])("«%s»", (text, date, mins, title) => {
    const w = parseWhen(text, now);
    expect(w.date).toEqual(date);
    expect(w.durationMin).toBe(mins);
    expect(titleFrom(text, w.used)).toBe(title);
  });

  it("sin rango ni duración no la inventa", () => {
    expect(parseWhen("dentista mañana 19 hs", now).durationMin).toBeUndefined();
  });
});

describe("lo que no dice cuándo no se lee", () => {
  it.each([
    "Comprar 15 de jamón",
    "Comprar el 15% de descuento",
    "Leer el capítulo 3/4",
    "Leer capítulos 3-4",
    "Leer páginas de 10 a 12",
    "Comprar 1/2 kilo de pan",
    "Comprar 3/4 de asado",
    "Comprar 2-3 manzanas",
    "Ver el partido 2-1",
    "Soporte 24/7",
    "Farmacia 24 hs",
    "Cena a las 24",
    "Renovar DNI en 2 meses",
    "Tomar 1 comprimido por 7 días",
    "Cumple de 15 de Abril",
    "Mesa de 10 a 12 personas",
    "Comprar 2 mayonesas",
    "Hacer mayo casera",
    "Llamar a Marzo",
    "Regalo para la mamá de Julio",
    "Llevar 2 horas de grabación",
    "Llevar 2 hs de grabación",
    "Dormir 8 horas",
    "Curso de 8 hs",
    "Tomar la pastilla cada 8 hs",
    "Estudiar por 2 horas",
    "Pagar $12.50",
    "Pasar por Avenida 9 de Julio",
    "Buscar un sobre en 25 de Mayo 1200",
    "Comprar pan para",
    // Fechas imposibles: tampoco se queda con la hora ni con el día suelto.
    "Dentista 31/2",
    "Dentista el 31/2 a las 10",
    "Dentista el 31 de febrero a las 10",
    "Dentista el viernes 31 de abril",
    "Dentista 3/15 a las 10",
    "Dentista el 29/2/2027",
    // Varios días no entran en un solo momento.
    "Vacaciones del 10 al 15 de marzo",
    "Vacaciones del 10/3 al 15/3 a las 9",
    "Viaje entre el 10 y el 15 de marzo",
    "Vacaciones los días 5 al 12 de enero",
    "Reservar los días 5 y 6 de enero",
  ])("«%s»", (text) => {
    const w = parseWhen(text, now);
    expect(w).toEqual({ date: null, used: [], hasTime: false, hasDay: false });
    expect(titleFrom(text, w.used)).toBe(text);
  });

  check([
    ["Comprar 15 de jamón mañana", at(2026, 12, 14), "Comprar 15 de jamón", "día"],
    ["Pagar 1.500 mañana", at(2026, 12, 14), "Pagar 1.500", "día"],
    ["Curso de 40 hs mañana", at(2026, 12, 14), "Curso de 40 hs", "día"],
    ["Comprar 15-20 globos mañana", at(2026, 12, 14), "Comprar 15-20 globos", "día"],
    [
      "Llevar 2 horas de grabación el lunes",
      at(2026, 12, 14),
      "Llevar 2 horas de grabación",
      "día",
    ],
    ["Cena con la mamá de Julio mañana", at(2026, 12, 14), "Cena con la mamá de Julio", "día"],
    ["Limpiar toda la mañana el lunes", at(2026, 12, 14), "Limpiar toda la mañana", "día"],
  ]);
});

describe("am y pm, y la hora que se supone", () => {
  check([
    ["pilates mañana 8 am", at(2026, 12, 14, 8), "Pilates", "día y hora"],
    ["gym mañana 7am", at(2026, 12, 14, 7), "Gym", "día y hora"],
    ["cena mañana 8 pm", at(2026, 12, 14, 20), "Cena", "día y hora"],
    ["cena mañana a las 8 p.m.", at(2026, 12, 14, 20), "Cena", "día y hora"],
    ["gym mañana 7:30 am", at(2026, 12, 14, 7, 30), "Gym", "día y hora"],
    ["gym mañana a las 7 y media am", at(2026, 12, 14, 7, 30), "Gym", "día y hora"],
    ["cole mañana 7:30", at(2026, 12, 14, 19, 30), "Cole", "día y hora"],
    ["almuerzo mañana 12 pm", at(2026, 12, 14, 12), "Almuerzo", "día y hora"],
    ["salir mañana 12 am", at(2026, 12, 14, 0), "Salir", "día y hora"],
    ["salir mañana 17 pm", at(2026, 12, 14), "Salir 17 pm", "día"],
    // Los minutos no son otra hora.
    ["reunión mañana a las 7 y 10 pm", at(2026, 12, 14, 19, 10), "Reunión", "día y hora"],
    ["reunión mañana a las 10 y 5 am", at(2026, 12, 14, 10, 5), "Reunión", "día y hora"],
    ["cena mañana a las 9 menos 10 pm", at(2026, 12, 14, 20, 50), "Cena", "día y hora"],
    ["cena mañana a las 9 menos cuarto pm", at(2026, 12, 14, 20, 45), "Cena", "día y hora"],
    ["la reunión de las 8 pm con Ana", at(2026, 12, 13, 20), "La reunión con Ana", "hora"],
    ["cena el 15, 8 pm", at(2026, 12, 15, 20), "Cena", "día y hora"],
    // Los minutos en palabras.
    ["cena mañana a las ocho y diez pm", at(2026, 12, 14, 20, 10), "Cena", "día y hora"],
    ["cena mañana a las 8 y veinte pm", at(2026, 12, 14, 20, 20), "Cena", "día y hora"],
    ["cena mañana a las ocho y cinco p.m.", at(2026, 12, 14, 20, 5), "Cena", "día y hora"],
    ["cena mañana a las 9 menos veinte pm", at(2026, 12, 14, 20, 40), "Cena", "día y hora"],
    [
      "cena mañana a las nueve menos veinticinco pm",
      at(2026, 12, 14, 20, 35),
      "Cena",
      "día y hora",
    ],
    ["cena mañana a las 8 y nueve pm", at(2026, 12, 14), "Cena a las 8 y nueve pm", "día"],
    ["cena mañana a las ocho o nueve pm", at(2026, 12, 14), "Cena a las ocho o nueve pm", "día"],
    ["cena mañana a las 8 y Miriam", at(2026, 12, 14, 8), "Cena y Miriam", "día y hora"],
    ["cena mañana cerca de las 9 pm", at(2026, 12, 14, 21), "Cena", "día y hora"],
    ["alrededor de las 9 pm llamar a Ana", at(2026, 12, 13, 21), "Llamar a Ana", "hora"],
    // «am» y «pm» después de la hora en palabras o de «hs».
    ["cena mañana a las ocho pm", at(2026, 12, 14, 20), "Cena", "día y hora"],
    [
      "cena mañana a las ocho y media p.m. con Ana",
      at(2026, 12, 14, 20, 30),
      "Cena con Ana",
      "día y hora",
    ],
    ["cena mañana a las nueve menos cuarto pm", at(2026, 12, 14, 20, 45), "Cena", "día y hora"],
    ["gym mañana a las siete am", at(2026, 12, 14, 7), "Gym", "día y hora"],
    ["salir mañana a las doce am", at(2026, 12, 14, 0), "Salir", "día y hora"],
    ["cena mañana 8 hs pm", at(2026, 12, 14, 20), "Cena", "día y hora"],
    ["cena mañana 8hs p. m.", at(2026, 12, 14, 20), "Cena", "día y hora"],
    ["cena mañana a las 8 hs de la noche", at(2026, 12, 14, 20), "Cena", "día y hora"],
    ["llamar mañana 13:30 pm", at(2026, 12, 14, 13, 30), "Llamar", "día y hora"],
    ["llamar mañana a las 17 am", at(2026, 12, 14), "Llamar a las 17 am", "día"],
    ["llamar mañana 17 hs am", at(2026, 12, 14), "Llamar 17 hs am", "día"],
    // Dos horas: la que dice «a las» es la primera; la otra queda en el título.
    ["pastilla a las 8 am y 8 pm", at(2026, 12, 14, 8), "Pastilla y 8 pm", "hora"],
    // Una hora dudosa no se lee, pero el día sí.
    ["cena mañana a las 8 o 9 pm", at(2026, 12, 14), "Cena a las 8 o 9 pm", "día"],
    ["entregar mañana antes de las 6 pm", at(2026, 12, 14), "Entregar antes de las 6 pm", "día"],
  ]);

  // Frases de la revisión: si una cambia de lectura, tiene que ser a propósito.
  check([
    ["reunión en la sala a las 3 pm", at(2026, 12, 13, 15), "Reunión en la sala", "hora"],
    ["turno mañana 9 am piso 3 pm", at(2026, 12, 14, 9), "Turno piso 3 pm", "día y hora"],
    ["cena el 15 8 pm", at(2026, 12, 15, 20), "Cena", "día y hora"],
    ["cena 5/1 8pm", at(2027, 1, 5, 20), "Cena", "día y hora"],
    ["cena el 5 de enero a las 8 pm", at(2027, 1, 5, 20), "Cena", "día y hora"],
    ["15 de enero 9 am dentista", at(2027, 1, 15, 9), "Dentista", "día y hora"],
    ["vuelo mañana 3 a. m.", at(2026, 12, 14, 3), "Vuelo", "día y hora"],
    ["cena mañana a las 8 pm con Ana", at(2026, 12, 14, 20), "Cena con Ana", "día y hora"],
    ["cena a eso de las 9 pm", at(2026, 12, 13, 21), "Cena", "hora"],
    ["almuerzo a la 1 pm", at(2026, 12, 13, 13), "Almuerzo", "hora"],
    ["llamar mañana 12:30 am", at(2026, 12, 14, 0, 30), "Llamar", "día y hora"],
    ["gym (7 am)", at(2026, 12, 14, 7), "Gym", "hora"],
    ["gym 7 a.m., después desayuno", at(2026, 12, 14, 7), "Gym, después desayuno", "hora"],
    ["tomar 2 pastillas 8 am", at(2026, 12, 14, 8), "Tomar 2 pastillas", "hora"],
    ["médico el viernes a la tarde 3 pm", at(2026, 12, 18, 15), "Médico", "día y hora"],
    ["gym 7am-8am", at(2026, 12, 14, 7), "Gym", "hora"],
    ["trabajo de 9 am a 18", at(2026, 12, 14, 9), "Trabajo", "hora"],
    ["fiesta de 11 pm a 3", at(2026, 12, 13, 23), "Fiesta", "hora"],
    ["clase de 11 a 1 pm", at(2026, 12, 13, 11), "Clase", "hora"],
  ]);

  it.each([
    ["trabajo mañana de 7 a 9 am", at(2026, 12, 14, 7), 120, "Trabajo"],
    ["trabajo mañana de 10 am a 2 pm", at(2026, 12, 14, 10), 240, "Trabajo"],
    ["fiesta mañana de 10 pm a 12 am", at(2026, 12, 14, 22), 120, "Fiesta"],
    ["fútbol mañana 7 a 9 pm", at(2026, 12, 14, 19), 120, "Fútbol"],
    ["fiesta mañana de 10 a 1 am", at(2026, 12, 14, 22), 180, "Fiesta"],
    ["guardia mañana de 10 a 1 de la mañana", at(2026, 12, 14, 22), 180, "Guardia"],
    ["cena mañana entre 8 y 9 pm", at(2026, 12, 14, 20), 60, "Cena"],
    ["cena mañana entre las 8 y las 9 pm", at(2026, 12, 14, 20), 60, "Cena"],
    ["cena mañana entre las 8 y las 9 de la noche", at(2026, 12, 14, 20), 60, "Cena"],
  ])("«%s»", (text, date, mins, title) => {
    const w = parseWhen(text, now);
    expect(w).toMatchObject({ date, durationMin: mins });
    expect(titleFrom(text, w.used)).toBe(title);
  });

  it.each([
    "Comprar 7 pilas",
    "Leer el capítulo 8",
    "Comprar 8 amoladoras",
    "Llamar a Pam",
    "Antes de las 6 pm mandar mail",
    "Hasta las 8 pm estudiar",
    "A partir de las 8 pm estudiar",
    "Llamar después de las 9 pm",
    "Pastilla 8 am y 8 pm",
    "Pastilla 8am 2pm 10pm",
    "Pastilla 8 hs am y 8 hs pm",
    "Comprar 8 ham",
    "Cena a las 8 o 9 pm",
    "Cena a las 8 y media o 9 pm",
    "Reunión 7 y 10 pm",
    "Clase de 10 a 12 am",
    "Pasar al nivel 2 am",
    "Comprar ocho pm",
    "Leer capítulo 8 am",
    "Aula 4 am",
    "Sala 3 pm",
    "Ver canal 7 a.m",
    "Escuchar radio 10 am",
  ])("«%s» no tiene hora", (text) => {
    expect(parseWhen(text, now)).toEqual({
      date: null,
      used: [],
      hasTime: false,
      hasDay: false,
    });
  });

  it("de 1 a 7 sin aclarar es la tarde, lo avisa, y se puede pedir la mañana", () => {
    const evening = parseWhen("gym mañana a las 7", now);
    expect(evening).toMatchObject({ date: at(2026, 12, 14, 19), guessedPart: true });
    const morning = parseWhen("gym mañana a las 7", now, { morning: true });
    expect(morning).toMatchObject({ date: at(2026, 12, 14, 7), guessedPart: true });
    // Sin día, es la próxima vez que llega esa hora.
    expect(parseWhen("gym a las 7", now, { morning: true }).date).toEqual(at(2026, 12, 14, 7));
    expect(parseWhen("yoga mañana de 5 a 7", now).guessedPart).toBe(true);
  });

  it.each([
    "gym mañana 7 am",
    "gym mañana a las siete pm",
    "gym mañana a las 7 de la tarde",
    "gym mañana 07:30",
    "gym mañana a las 8",
    "gym mañana a las 19",
    "trabajo mañana de 7 a 15",
    "gym mañana",
  ])("«%s» no supone nada", (text) => {
    expect(parseWhen(text, now)).not.toHaveProperty("guessedPart");
  });
});
