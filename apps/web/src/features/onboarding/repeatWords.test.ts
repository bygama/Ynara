import { describe, expect, it } from "vitest";
import { parseWhen, titleFrom } from "@/features/agenda/nuevo/parseWhen";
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
    ["todos los santos días tomar la pastilla a las 9", "RRULE:FREQ=DAILY"],
    ["los findes salir a correr", "RRULE:FREQ=WEEKLY;BYDAY=SA,SU"],
    ["cada finde llamar a la abuela", "RRULE:FREQ=WEEKLY;BYDAY=SA,SU"],
    ["correr todos los findes a las 9", "RRULE:FREQ=WEEKLY;BYDAY=SA,SU"],
    ["pilates los lunes 8 am", "RRULE:FREQ=WEEKLY;BYDAY=MO"],
  ])("«%s»", (text, rule) => {
    expect(readRepeat(text)).toMatchObject({ rule, unread: false });
  });

  it.each([
    "pagar cada 15 días",
    "pagar el alquiler todos los meses",
    "tomar el antibiótico todos los días por 7 días",
    "regar día por medio",
    "terapia un martes sí y uno no a las 18",
    "regar día sí, día no",
    "gym día sí día no a las 7",
    "terapia martes sí martes no a las 18",
    "los findes largos ir a Mar del Plata",
    "viajar los fines de semana largos",
    "pagar la tarjeta todos los 10",
    "pagar la luz los días 5",
    // Un salto, un final o una excepción.
    "yoga todos los días a partir del lunes",
    "yoga todos los días empezando el lunes",
    "pastilla todos los días a las 9 empezando el 5",
    "yoga todos los días a partir del 5",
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
    "pastilla todos los días 8 am y 8 pm",
    "pastilla todos los días 8 am, 8 pm",
    "pastilla todos los días 8am 2pm 10pm",
    "pastilla todos los días 8 hs am y 8 hs pm",
    "pastilla todos los días a las 8 am y 20 hs",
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
    "invitar a todos los 10 finalistas",
    "ir a lo de Ana este finde",
    "decirle que sí y no olvidarme",
    "preguntar si una no viene",
    "vacaciones los días 5 al 12 de enero",
    "reservar los días 5, 6 y 7 de enero",
  ])("«%s» no se repite", (text) => {
    expect(readRepeat(text)).toEqual({ rule: null, unread: false, rest: text });
  });

  it.each([
    ["yoga todos los lunes menos feriados", "yoga todos los lunes"],
    ["ir todos los martes hasta lo de Ana mañana a las 10", "ir todos los martes mañana a las 10"],
    ["yoga todos los días hasta pasado mañana a las 8", "yoga todos los días a las 8"],
    ["trabajar hasta tarde todos los lunes", "trabajar todos los lunes"],
    ["antibiótico todos los días a las 8 hasta el viernes", "antibiótico todos los días a las 8"],
    ["llamar todos los días menos el domingo a las 9", "llamar todos los días a las 9"],
    ["caminar todos los días hasta el 15 de marzo 8 am", "caminar todos los días 8 am"],
  ])("«%s»: la excepción o el final no son la fecha", (text, rest) => {
    const read = readRepeat(text);
    expect(read).toMatchObject({ rule: null, unread: true });
    expect(read.rest.replace(/\s+/g, " ").trim()).toBe(rest);
  });

  // Miércoles 30 de diciembre de 2026, 10:00: la hora y el título salen de `rest`.
  it.each([
    ["fútbol los jueves de 9 a 10 pm", "21:00", 60, "Fútbol"],
    ["gym los lunes de 7 a 8 am", "07:00", 60, "Gym"],
    ["gym los lunes de 7 a 8 de la mañana", "07:00", 60, "Gym"],
    ["los lunes de 7 a 8 am yoga", "07:00", 60, "Yoga"],
    ["yoga los lunes de 19 a 20 hs", "19:00", 60, "Yoga"],
    ["los lunes de 19 a 20 hs yoga", "19:00", 60, "Yoga"],
    ["los lunes de 19 a 20 yoga", "19:00", 60, "Yoga"],
    ["yoga los lunes de 19 a 20 con Ana", "19:00", 60, "Yoga con Ana"],
    ["yoga los lunes de 19 a 20 en el club", "19:00", 60, "Yoga en el club"],
    ["trabajo de lunes a viernes de 9 a 6 pm", "09:00", 540, "Trabajo"],
    ["trabajo de lunes a viernes de 9 am a 6 pm", "09:00", 540, "Trabajo"],
    ["estudiar todos los días a partir de las 8 pm", "20:00", undefined, "Estudiar"],
    ["estudiar todos los días a partir de las 20", "20:00", undefined, "Estudiar"],
    ["estudiar todos los días desde las 8 pm", "20:00", undefined, "Estudiar"],
    ["pastilla todos los días a las 9 menos veinte pm", "20:40", undefined, "Pastilla"],
    ["yoga todos los días a partir de mañana a las 9", "09:00", undefined, "Yoga"],
    ["pastilla todos los días a las 9 empezando mañana", "09:00", undefined, "Pastilla"],
  ])("«%s»: %s, %s minutos, «%s»", (text, time, minutes, title) => {
    const { rule, rest } = readRepeat(text);
    const read = parseWhen(rest, new Date(2026, 11, 30, 10));
    expect(rule).not.toBeNull();
    expect(read.date?.toTimeString().slice(0, 5)).toBe(time);
    expect(read.durationMin).toBe(minutes);
    expect(titleFrom(rest, read.used)).toBe(title);
  });
});
