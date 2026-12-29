import type { ModeIdT } from "@/features/_shared/schemas";
import { AdminModesOut, type AdminModesOutT } from "@/features/modes/schemas";
import { RANGE_DAYS } from "@/lib/time";
import type { RangeId } from "@/stores/range";
import { launchSeries } from "./seed";

/**
 * Fixture de `GET /v1/admin/modes` (blueprint §4.7).
 *
 * Mix [productividad 42%, estudio 23%, bienestar 14%, vida 12%, memoria 9%].
 * Duración media por modo (memoria la más larga: sesiones de recordar son más
 * extensas), con cerradas y abiertas coherentes. El total es el de las charlas del
 * período, como en `overview`.
 */

/** Pesos del mix por modo (suman 1.0). Orden de dominancia del producto. */
const MIX_WEIGHTS: { mode: ModeIdT; pct: number; avg_minutes: number }[] = [
  { mode: "productividad", pct: 42, avg_minutes: 9.4 },
  { mode: "estudio", pct: 23, avg_minutes: 18.7 },
  { mode: "bienestar", pct: 14, avg_minutes: 12.1 },
  { mode: "vida", pct: 12, avg_minutes: 7.8 },
  { mode: "memoria", pct: 9, avg_minutes: 21.5 },
];

export function modesFixture(range: RangeId): AdminModesOutT {
  const charlas = launchSeries(RANGE_DAYS[range]).reduce((sum, d) => sum + d.value, 0);

  const mix = MIX_WEIGHTS.map(({ mode, pct }) => ({
    mode,
    sessions: Math.round((charlas * pct) / 100),
    pct,
  }));
  const total = mix.reduce((sum, m) => sum + m.sessions, 0);

  const duration = MIX_WEIGHTS.map(({ mode, pct, avg_minutes }) => {
    const sessions = Math.round((total * pct) / 100);
    const open = Math.round(sessions * 0.07); // ~7% en curso
    return {
      mode,
      avg_minutes,
      closed_sessions: sessions - open,
      open_sessions: open,
    };
  });

  return AdminModesOut.parse({ total, mix, duration });
}
