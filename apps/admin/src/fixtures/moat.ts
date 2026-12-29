import { AdminMoatOut, type AdminMoatOutT, type MoatLayerT } from "@/features/moat/schemas";
import { RANGE_DAYS } from "@/lib/time";
import type { RangeId } from "@/stores/range";
import { FIXTURE_NOW, launchSeries, minutesBack, mulberry32, seededUuid } from "./seed";

/**
 * Fixture de `GET /v1/admin/moat`, con la escala de producción: unos cientos de recuerdos.
 * `growth` son los nuevos de cada día (así lo manda el backend), no el acumulado.
 *
 * Privacidad: `recent_episodic` jamás trae `summary`/`content`: id, fecha y si es
 * delicado, nada más.
 */

const RANGE_SEED: Record<RangeId, number> = {
  "24h": 401,
  "7d": 407,
  "30d": 430,
  "90d": 490,
};

const COUNTS = { semantic: 184, episodic: 71, procedural: 16 } as const;

/** Recuerdos nuevos por día: van detrás de las charlas, `perChat` por cada una. */
function growthSeries(key: MoatLayerT, perChat: number, days: number, now: Date) {
  const points = launchSeries(days, now).map(({ date, value }) => ({
    date,
    value: Math.round(value * perChat),
  }));
  return { key, points };
}

export function moatFixture(range: RangeId, now: Date = FIXTURE_NOW): AdminMoatOutT {
  const seed = RANGE_SEED[range];
  const days = RANGE_DAYS[range];

  const data: AdminMoatOutT = {
    counts: { ...COUNTS },
    deltas: {
      semantic: { pct: 4.1, direction: "up" },
      episodic: { pct: 2.8, direction: "up" },
      procedural: { pct: 0.4, direction: "flat" },
    },
    growth: [
      growthSeries("semantic", 1.5, days, now),
      growthSeries("episodic", 0.6, days, now),
      growthSeries("procedural", 0.13, days, now),
    ],
    procedural: {
      stale_count: 2,
      healthy_count: 14,
      confidence_buckets: [
        { range: "0.0–0.2", count: 1 },
        { range: "0.2–0.4", count: 1 },
        { range: "0.4–0.6", count: 3 },
        { range: "0.6–0.8", count: 5 },
        { range: "0.8–1.0", count: 6 },
      ],
    },
    consolidation: {
      backlog: 0,
      recent_episodic: Array.from({ length: 8 }, (_, i) => ({
        id: seededUuid(seed * 31 + i),
        occurred_at: minutesBack(i * 13 + 4, now),
        is_sensitive: mulberry32(seed + i)() < 0.22,
      })),
    },
  };

  return AdminMoatOut.parse(data);
}
