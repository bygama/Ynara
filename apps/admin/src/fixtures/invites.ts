import { InviteCodeList, InviteCodeOut, type InviteCodeOutT } from "@/features/invites/schemas";
import { FIXTURE_NOW, seededUuid } from "./seed";

/**
 * Fixture de `GET /v1/admin/invite-codes` (registro por invitación).
 *
 * Un código por estado (`active`, `exhausted`, `expired`, `inactive`) para ver la
 * pantalla entera en dev. Los códigos son de ejemplo, del mismo alfabeto que generan
 * el backend y el alta. Del más nuevo al más viejo, como el listado real.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

function isoDaysFrom(now: Date, days: number): string {
  return new Date(now.getTime() + days * DAY_MS).toISOString();
}

export function invitesFixture(now: Date = FIXTURE_NOW): { items: InviteCodeOutT[] } {
  return InviteCodeList.parse({
    items: [
      {
        id: seededUuid(9101),
        code: "BETA-UNSAM",
        max_uses: 40,
        uses: 12,
        remaining: 28,
        is_active: true,
        expires_at: isoDaysFrom(now, 30),
        created_at: isoDaysFrom(now, -1),
        status: "active",
      },
      {
        id: seededUuid(9102),
        code: "K7MQ2XRH4P",
        max_uses: 5,
        uses: 5,
        remaining: 0,
        is_active: true,
        expires_at: null,
        created_at: isoDaysFrom(now, -3),
        status: "exhausted",
      },
      {
        id: seededUuid(9103),
        code: "PILOTO-JUNIO",
        max_uses: 10,
        uses: 4,
        remaining: 6,
        is_active: true,
        expires_at: isoDaysFrom(now, -2),
        created_at: isoDaysFrom(now, -12),
        status: "expired",
      },
      {
        id: seededUuid(9104),
        code: "W3TZ9BNC6D",
        max_uses: 3,
        uses: 1,
        remaining: 2,
        is_active: false,
        expires_at: null,
        created_at: isoDaysFrom(now, -20),
        status: "inactive",
      },
    ],
  });
}

/**
 * Respuesta del alta en dev: el código pedido (o uno fijo si no vino) con cupo entero.
 * Mismo cálculo de `remaining`/`status` que hace el backend al crear.
 */
export function createdInviteFixture(
  input: { code?: string; max_uses: number; expires_at?: string },
  seq: number,
  now: Date = new Date(),
): InviteCodeOutT {
  return InviteCodeOut.parse({
    id: seededUuid(9200 + seq),
    code: input.code ?? `DEVCODE${String(seq).padStart(3, "0")}`,
    max_uses: input.max_uses,
    uses: 0,
    remaining: input.max_uses,
    is_active: true,
    expires_at: input.expires_at ?? null,
    created_at: now.toISOString(),
    status: "active",
  });
}
