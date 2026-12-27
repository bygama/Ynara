import { z } from "zod";

/**
 * Contrato de `GET /v1/admin/usage?days=` (espeja `AdminUsageOut` de
 * `app/schemas/admin.py`), en snake_case como viaja por la red.
 *
 * Los costos van en micro-USD (1 USD = 1.000.000). `cost_micros` es solo lo guardado;
 * lo que le falta va aparte: `estimated_*` son las llamadas que no informaron su uso,
 * con lo que les cobra el tope diario, y `uncosted_calls` las que no tienen costo de
 * ninguna forma. Si alguna no es 0, el gasto está incompleto y la UI lo dice.
 *
 * Privacidad: solo contadores, plan y `user_id` opaco. El `z.object` descarta
 * cualquier campo que no esté declarado acá.
 */

const count = z.number().int().nonnegative();
/** Día `YYYY-MM-DD` en el huso de la app. Se trata como texto, no como `Date` local. */
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/** El costo y lo que le falta: lo comparten cada fila y el mes. */
const Spend = z.object({
  cost_micros: count,
  estimated_calls: count,
  estimated_cost_micros: count,
  uncosted_calls: count,
});
export type SpendT = z.infer<typeof Spend>;

export const UsageDayRow = Spend.extend({
  day,
  user_id: z.string().uuid(),
  model: z.string(),
  calls: count,
  model_priced: z.boolean(),
  /** El plan de HOY de la cuenta, no el que tenía ese día. */
  plan: z.enum(["free", "premium"]),
});
export type UsageDayRowT = z.infer<typeof UsageDayRow>;

export const AdminUsageOut = z.object({
  days: z.number().int().positive(),
  since: day,
  today: day,
  monthly_budget_usd: z.number().positive(),
  month: Spend.extend({ start: day }),
  rows: z.array(UsageDayRow),
});
export type AdminUsageOutT = z.infer<typeof AdminUsageOut>;
