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
