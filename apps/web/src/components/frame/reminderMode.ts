import { AUTO_MODE, type ChatRequestMode } from "@ynara/shared-schemas";

/**
 * El modo para pedirle a Ynara que recuerde o agende algo: solo Productividad lo hace, así
 * que va ahí (o en Automático, que lo elige solo) y no en el modo en que se esté.
 */
export function reminderMode(current: ChatRequestMode): ChatRequestMode {
  return current === AUTO_MODE ? AUTO_MODE : "productividad";
}

const REMINDER_START =
  /^(recordame|recordarme|haceme acordar|acordame|avisame|agendame)(?=[\s,:.]|$)/;

/** ¿El texto arranca pidiendo un recordatorio? («Recordame pagar la luz»). */
export function asksForReminder(text: string): boolean {
  const plain = text
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "");
  return REMINDER_START.test(plain);
}
