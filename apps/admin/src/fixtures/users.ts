import { AdminPeopleOut, type AdminPeopleOutT, type PersonT } from "@/features/users/people";
import { AdminUsersOut, type AdminUsersOutT } from "@/features/users/schemas";
import { RANGE_DAYS } from "@/lib/time";
import type { RangeId } from "@/stores/range";
import {
  daysBack,
  FIXTURE_NOW,
  heatLevel,
  launchSeries,
  minutesBack,
  seededUuid,
  weeklySeasonalSeries,
} from "./seed";

/**
 * Fixture de `GET /v1/admin/users` y `GET /v1/admin/people`, con la escala de producción:
 * 26 cuentas inventadas, casi todas del mismo día, y actividad solo en las últimas
 * semanas. Los mails ya salen tapados, como del backend.
 */

const RANGE_SEED: Record<RangeId, number> = {
  "24h": 211,
  "7d": 217,
  "30d": 230,
  "90d": 290,
};

/** Heatmap 53×7 (~371 días) con estacionalidad semanal y nivel por cuantiles. */
function buildHeatmap(now: Date = FIXTURE_NOW): AdminUsersOutT["heatmap"] {
  const series = launchSeries(53 * 7, now);
  return series.map(({ date, value }) => ({
    date,
    count: value,
    level: heatLevel(value),
  }));
}

const NAMES = [
  ["Sofía", "so"],
  ["Joaquín Ferreyra", "jf"],
  ["Milagros", "mi"],
  ["Tomi", "to"],
  ["Valentina Ríos", "va"],
  [null, "ca"],
  ["Bautista", "ba"],
  ["Lucía M.", "lu"],
  ["Ramiro", "ra"],
  ["Agustina Peralta", "ag"],
  ["Nico", "ni"],
  ["Camila", "cp"],
  ["Franco", "fr"],
  ["Julieta", "ju"],
  ["Mateo", "ma"],
  ["Abril", "ab"],
  ["Lautaro Domínguez", "la"],
  ["Martina", "mr"],
  ["Santi", "sa"],
  ["Guadalupe", "gu"],
  ["Ignacio", "ig"],
  ["Paula", "pa"],
  ["Ezequiel", "ez"],
  ["Morena", "mo"],
  ["Facu", "fa"],
  ["Brenda Villalba", "br"],
] as const;

/** Las primeras charlaron hace poco; las últimas tienen cuenta y nunca escribieron. */
const PEOPLE = NAMES.map(([name, start], i) => ({
  name,
  start,
  chats: i > 20 ? 0 : Math.max(1, 19 - i * 2),
  lastChatMinutes: i > 20 ? null : 12 + i * i * 55,
  joinedDaysBack: i === 14 ? 80 : i < 3 ? 3 : 10 + (i % 2),
}));

function joinedByDay(range: RangeId, now: Date) {
  return daysBack(RANGE_DAYS[range], now).map((date, i, days) => ({
    date,
    count: PEOPLE.filter((p) => p.joinedDaysBack === days.length - 1 - i).length,
  }));
}

export function peopleFixture(
  limit: number,
  offset: number,
  now: Date = FIXTURE_NOW,
): AdminPeopleOutT {
  const items: PersonT[] = PEOPLE.map((p, i) => ({
    user_id: seededUuid(9200 + i),
    display_name: p.name,
    email_masked: `${p.start}•••@${i % 5 === 3 ? "hotmail.com" : "gmail.com"}`,
    joined_at: minutesBack(p.joinedDaysBack * 24 * 60, now),
    last_chat_at: p.lastChatMinutes === null ? null : minutesBack(p.lastChatMinutes, now),
    sign_in: i % 3 === 0 ? ["google"] : ["password"],
    onboarding_completed: i !== 5 && i < 23,
    is_team: i === 14,
    plan: i === 1 ? "premium" : "free",
    premium_until: i === 1 ? minutesBack(-30 * 24 * 60, now) : null,
    chats: p.chats,
    active_days: Math.min(p.chats, 6),
    cost_micros: p.chats * 31_400,
    cost_incomplete: i === 2,
  }));
  return AdminPeopleOut.parse({
    total: items.length,
    items: items.slice(offset, offset + limit),
  });
}

export function usersFixture(range: RangeId, now: Date = FIXTURE_NOW): AdminUsersOutT {
  const seed = RANGE_SEED[range];
  const spark = (offset: number) =>
    weeklySeasonalSeries(14, 30, seed + offset, now).map((p) => p.value);

  const data: AdminUsersOutT = {
    activity: {
      dau: { value: 180, delta: { pct: 2.6, direction: "up" }, spark: spark(1) },
      wau: { value: 620, delta: { pct: 1.4, direction: "up" }, spark: spark(2) },
      mau: { value: 1100, delta: { pct: 0.8, direction: "flat" }, spark: spark(3) },
      is_approximate: true,
    },
    heatmap: buildHeatmap(now),
    conversion: {
      ephemeral: 740,
      registered: 500,
      conversion_pct: 40.3,
      is_estimate: true,
    },
    signups: joinedByDay(range, now),
    people: {
      total: PEOPLE.length,
      new: joinedByDay(range, now).reduce((sum, d) => sum + d.count, 0),
      previous_new: 0,
      active: Math.min(PEOPLE.length, 4 + Math.round(RANGE_DAYS[range] / 5)),
      previous_active: range === "7d" ? 17 : 0,
      active_series: launchSeries(RANGE_DAYS[range], now).map(({ date, value }) => ({
        date,
        value: Math.min(14, Math.ceil(value / 3)),
      })),
    },
  };

  return AdminUsersOut.parse(data);
}
