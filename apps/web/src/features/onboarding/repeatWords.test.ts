import { describe, expect, it } from "vitest";
import { readRepeat } from "./repeatWords";

describe("la repetición en palabras", () => {
  it.each([
    ["tomar agua todos los días", "RRULE:FREQ=DAILY"],
    ["tomar agua cada día a las 9", "RRULE:FREQ=DAILY"],
    ["yoga los lunes", "RRULE:FREQ=WEEKLY;BYDAY=MO"],
    ["yoga cada miércoles", "RRULE:FREQ=WEEKLY;BYDAY=WE"],
    ["yoga todos los martes, jueves y sábados", "RRULE:FREQ=WEEKLY;BYDAY=TU,TH,SA"],
    ["pasear al perro de lunes a viernes", "RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR"],
    ["pasear todos los días de lunes a sábado", "RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR,SA"],
    ["fichar todos los días hábiles", "RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR"],
    ["llamar a la abuela los fines de semana", "RRULE:FREQ=WEEKLY;BYDAY=SA,SU"],
  ])("«%s»", (text, rule) => {
    expect(readRepeat(text)).toMatchObject({ rule, unread: false });
  });

  it.each([
    "pagar cada 15 días",
    "pagar el alquiler todos los meses",
    "yoga todos los lunes menos feriados",
    "tomar el antibiótico todos los días por 7 días",
    "regar día por medio",
  ])("«%s»: dice que se repite, pero no lo inventa", (text) => {
    expect(readRepeat(text)).toEqual({ rule: null, unread: true, rest: text });
  });

  it.each([
    "pagar la luz el viernes",
    "turno el lunes a las 10",
    "llamar a mamá",
  ])("«%s» no se repite", (text) => {
    expect(readRepeat(text)).toEqual({ rule: null, unread: false, rest: text });
  });
});
