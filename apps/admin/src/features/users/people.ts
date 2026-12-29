import { z } from "zod";

/**
 * Contrato de `GET /v1/admin/people?range=&limit=&offset=`: la lista de personas.
 *
 * Es el único lugar del panel con nombre y mail, y el mail llega ya tapado desde el
 * backend (`so•••@gmail.com`): el panel nunca recibe el entero (enmienda de ADR-017). El
 * schema lo exige, así un mail sin tapar corta acá y no llega a la pantalla.
 */

const count = z.number().int().nonnegative();

export const Person = z.object({
  user_id: z.string().uuid(),
  /** Texto libre: si alguien puso su mail como nombre y vino sin tapar, no se muestra. */
  display_name: z
    .string()
    .nullable()
    .transform((name) => (name?.includes("@") && !name.includes("•••") ? null : name)),
  email_masked: z.string().includes("•••").nullable(),
  joined_at: z.string(),
  last_chat_at: z.string().nullable(),
  sign_in: z.array(z.enum(["password", "google"])),
  onboarding_completed: z.boolean(),
  is_team: z.boolean(),
  plan: z.enum(["free", "premium"]),
  premium_until: z.string().nullable(),
  /** Desde acá, en el período pedido. */
  chats: count,
  active_days: count,
  cost_micros: count,
  /** Falta el costo de alguna llamada: `cost_micros` es un piso. */
  cost_incomplete: z.boolean(),
});
export type PersonT = z.infer<typeof Person>;

export const AdminPeopleOut = z.object({ total: count, items: z.array(Person) });
export type AdminPeopleOutT = z.infer<typeof AdminPeopleOut>;
