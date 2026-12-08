import { type ModesResponse, ModesResponseSchema } from "@ynara/shared-schemas";
import { api } from "../../api";

/**
 * Catálogo de modos (`GET /v1/modes`, sin auth). Hoy los clientes lo leen por
 * `auto_mode_enabled` (ADR-035 D7): ofrecer «Automático» o no.
 */
export async function getModes(): Promise<ModesResponse> {
  const raw = await api.get<unknown>("/v1/modes");
  return ModesResponseSchema.parse(raw);
}
