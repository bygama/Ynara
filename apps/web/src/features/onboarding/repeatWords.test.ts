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
    ["yoga cada lunes y cada jueves a las 19", "RRULE:FREQ=WEEKLY;BYDAY=MO,TH"],
    ["los lunes gimnasio a las 19", "RRULE:FREQ=WEEKLY;BYDAY=MO"],
    ["llamar los domingos a mamá a las 10", "RRULE:FREQ=WEEKLY;BYDAY=SU"],
    ["inglés los martes de 18 a 19", "RRULE:FREQ=WEEKLY;BYDAY=TU"],
    ["tomar todos los días la pastilla a las 9", "RRULE:FREQ=DAILY"],
    ["regar todos los días a las 8 de la mañana", "RRULE:FREQ=DAILY"],
    ["estudiar todos los días a la noche", "RRULE:FREQ=DAILY"],
    ["pastilla todos los días a las 9 y media", "RRULE:FREQ=DAILY"],
    ["pastilla todos los días a las 9 menos cuarto", "RRULE:FREQ=DAILY"],
    ["pastilla todos los días a las 8 y 30", "RRULE:FREQ=DAILY"],
  ])("«%s»", (text, rule) => {
    expect(readRepeat(text)).toMatchObject({ rule, unread: false });
  });

  it.each([
    "pagar cada 15 días",
    "pagar el alquiler todos los meses",
    "yoga todos los lunes menos feriados",
    "tomar el antibiótico todos los días por 7 días",
    "regar día por medio",
    // Un salto, un final o una excepción.
    "pagar la luz cada lunes por medio a las 9",
    "yoga cada dos lunes",
    "yoga los lunes de marzo a las 9",
    "yoga los lunes desde marzo",
    "caminar todos los días esta semana",
    "caminar todos los días por siete días",
    "pagar el alquiler el 5 de cada mes",
    "tomar la pastilla cada 8 horas",
    "regar todas las mañanas a las 8",
    "yoga dos veces por semana",
    // Más de un momento por día.
    "pastilla todos los días a las 9 y a las 21",
    "pastilla todos los días a las 9 y 21 hs",
    "pastilla todos los días a las 9, 15 y 21",
    "pastilla todos los días a la mañana y a la noche",
    "pastilla todos los días a las 9 y a la noche",
    // Días sueltos, sin decir si es siempre.
    "gimnasio lunes y jueves a las 19",
    "reunión lunes, miércoles y viernes a las 10",
    "fichar lunes a viernes a las 9",
    "turno el lunes y el jueves a las 10",
    "asado domingos a las 13",
    "yoga los lunes a las 10 y el jueves a las 12",
    // Los días son parte de otra cosa.
    "comprar entradas para los lunes de cine",
    "ir a los sábados culturales mañana a las 10",
    "preparar la clase de los lunes",
  ])("«%s»: dice que se repite, pero no lo inventa", (text) => {
    expect(readRepeat(text)).toEqual({ rule: null, unread: true, rest: text });
  });

  it.each([
    "pagar la luz el viernes",
    "turno el lunes a las 10",
    "llamar a mamá",
    "dejar una nota a cada uno mañana a las 9",
    "llevar todas las cosas mañana a las 9",
  ])("«%s» no se repite", (text) => {
    expect(readRepeat(text)).toEqual({ rule: null, unread: false, rest: text });
  });
});
