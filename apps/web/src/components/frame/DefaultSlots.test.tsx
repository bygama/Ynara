import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import type { AgendaEvent } from "@ynara/shared-schemas";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { qk } from "@/lib/queryKeys";

vi.mock("next/navigation", () => ({
  usePathname: () => "/hoy",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));
vi.mock("@ynara/core/api", () => ({ api: { get: () => new Promise(() => {}) } }));
vi.mock("./FrameContext", () => ({
  useFrameActions: () => ({ openVoice: vi.fn(), openPalette: vi.fn() }),
}));

const { DefaultFan } = await import("./DefaultSlots");
const { eventsRangeAround, UPCOMING_DAYS } = await import("./eventsRange");

function eventAt(id: string, startAt: string): AgendaEvent {
  return {
    id,
    title: id,
    start_at: startAt,
    duration_min: 30,
    mode: null,
    status: "confirmed",
    location: null,
  };
}

describe("DefaultFan — Lo que guardo", () => {
  beforeEach(() => {
    vi.useRealTimers();
  });

  it("cuenta los eventos por venir de las próximas dos semanas, series incluidas", async () => {
    const now = new Date();
    const range = eventsRangeAround(now, 0, UPCOMING_DAYS);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const inHours = (h: number) => new Date(now.getTime() + h * 3_600_000).toISOString();
    client.setQueryData(qk.agenda.range(range.from, range.to), [
      eventAt("00000000-0000-4000-8000-000000000001", inHours(-2)),
      eventAt("00000000-0000-4000-8000-000000000002", inHours(2)),
      eventAt("00000000-0000-4000-8000-000000000003", inHours(48)),
      // Una serie semanal que empezó hace un mes: vuelve una sola vez, con su primer inicio.
      {
        ...eventAt("00000000-0000-4000-8000-000000000004", inHours(-24 * 30)),
        time_zone: "America/Argentina/Buenos_Aires",
        recurrence: ["RRULE:FREQ=WEEKLY"],
      },
    ]);
    render(
      <QueryClientProvider client={client}>
        <DefaultFan section={null} />
      </QueryClientProvider>,
    );

    expect(await screen.findByText("4 eventos en 14 días")).toBeInTheDocument();
  });
});
