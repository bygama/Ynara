import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "@/components/kit/ToastStack";
import { useToggleReminder } from "@/features/agenda/nuevo/data";
import type { DayReminder } from "@/features/agenda/nuevo/day";
import { type UserOut, useRevokeOtherSessions } from "@/features/profile/api";
import { VosAccountGroup } from "@/features/profile/components/vos/VosAccountGroup";
import { useAccountPreferences } from "@/features/profile/useAccountPreferences";
import { SessionChangedError } from "@/lib/api";
import { qk } from "@/lib/queryKeys";
import { useSessionChange } from "@/lib/sessionChange";
import { useUserStore } from "@/stores/user";
import { AccountScope } from "./AccountScope";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));

const ANA = {
  id: "11111111-1111-4111-8111-111111111111",
  email: "ana@ynara.test",
  display_name: "Ana Clara",
  is_ephemeral: false,
  onboarding_completed: true,
  retention_sensitive_days: 365,
  time_zone: "America/Argentina/Buenos_Aires",
  preferences: {},
  created_at: "2026-12-01T00:00:00Z",
  updated_at: "2026-12-01T00:00:00Z",
  has_password: true,
  has_google: false,
};
const REMINDER = {
  id: "r1",
  done: false,
  repeats: false,
  at: new Date(),
} as unknown as DayReminder;

const revert = vi.fn();
function Others() {
  const prefs = useAccountPreferences(undefined);
  const toggle = useToggleReminder();
  return (
    <>
      <button
        type="button"
        onClick={() => prefs.save({ theme: "dark" }, { isCurrent: () => true, revert })}
      >
        Tema
      </button>
      <button type="button" onClick={() => prefs.set("hands_free", true)}>
        Manos libres
      </button>
      <button type="button" onClick={() => toggle(REMINDER)}>
        Hecho
      </button>
    </>
  );
}

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    this.open = false;
    this.dispatchEvent(new Event("close"));
  };
});
beforeEach(() => {
  localStorage.clear();
  revert.mockClear();
  useUserStore.getState().reset();
  useUserStore.getState().setAuth({ userId: "a", token: "a1", refreshToken: "a-r1" });
  useUserStore.getState().setDisplayName("Ana");
});
afterEach(() => {
  vi.unstubAllGlobals();
  useUserStore.getState().reset();
});

/** En otra pestaña entra B: se guarda y avisa con el evento `storage`. */
function otherTabEnters() {
  const saved = JSON.parse(localStorage.getItem("ynara.user") ?? "{}");
  saved.state = {
    ...saved.state,
    userId: "b",
    token: "b1",
    refreshToken: "b-r1",
    displayName: "Beto",
  };
  localStorage.setItem("ynara.user", JSON.stringify(saved));
  window.dispatchEvent(new StorageEvent("storage", { key: "ynara.user" }));
}

it.each([
  ["entra otra cuenta en otra pestaña", otherTabEnters, "b", "Beto"],
  ["sale", () => useUserStore.getState().reset(), null, ""],
])("si %s, lo que contestan los pedidos de antes no se guarda ni se muestra", async (_, change, userId, name) => {
  let answer: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    answer = resolve;
  });
  const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => {
    await gate;
    return new Response(JSON.stringify(ANA), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  });
  vi.stubGlobal("fetch", fetchMock);
  const client = new QueryClient();
  client.setQueryData(qk.reminders.all(), [{ id: "r1", status: "pending" }]);
  render(
    <QueryClientProvider client={client}>
      <AccountScope>
        <ToastProvider>
          <VosAccountGroup me={ANA as unknown as UserOut} />
          <Others />
        </ToastProvider>
      </AccountScope>
    </QueryClientProvider>,
  );
  const field = screen.getByRole("textbox", { name: "Cómo te llamo" });
  await userEvent.clear(field);
  await userEvent.click(field);
  await userEvent.paste("Ana Clara");
  await userEvent.click(screen.getByRole("button", { name: "Guardar" }));
  await userEvent.click(screen.getByRole("button", { name: "Tema" }));
  await userEvent.click(screen.getByRole("button", { name: "Manos libres" }));
  await userEvent.click(screen.getByRole("button", { name: "Hecho" }));
  expect(fetchMock).toHaveBeenCalledTimes(4);

  await act(async () => {
    change();
    client.clear();
  });
  await act(async () => {
    answer();
    await new Promise((resolve) => setTimeout(resolve, 50));
  });

  expect(useUserStore.getState().userId).toBe(userId);
  expect(useUserStore.getState().displayName ?? "").toBe(name);
  expect(client.getQueryData(qk.profile.me())).toBeUndefined();
  expect(client.getQueryData(qk.reminders.all())).toBeUndefined();
  expect(revert).not.toHaveBeenCalled();
  expect(screen.queryByText(/No pude|Nombre guardado/)).toBeNull();
});

it("cerrar las otras sesiones no se repite como la cuenta que entró en el medio", async () => {
  const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => {
    otherTabEnters();
    await useUserStore.persist.rehydrate();
    return new Response("{}", { status: 403, headers: { "Content-Type": "application/json" } });
  });
  vi.stubGlobal("fetch", fetchMock);
  const client = new QueryClient();
  const { result } = renderHook(
    () => {
      const session = useSessionChange();
      const revoke = useRevokeOtherSessions({
        saveTokens: session.saveTokens,
        getRefreshToken: () => useUserStore.getState().refreshToken,
      });
      return () => session.run(() => revoke.mutateAsync());
    },
    {
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    },
  );
  await act(async () => {
    await expect(result.current()).rejects.toBeInstanceOf(SessionChangedError);
  });
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(useUserStore.getState()).toMatchObject({ userId: "b", token: "b1" });
});

describe("un cambio de sesión que no contesta", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** Vos con la cuenta de Ana y un servidor que no contesta nunca. */
  function openVos() {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise(() => {})),
    );
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ToastProvider>
          <VosAccountGroup me={ANA as unknown as UserOut} />
        </ToastProvider>
      </QueryClientProvider>,
    );
    return userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  }
  const marks = () =>
    Object.keys(localStorage).filter((key) => key.startsWith("ynara.session-change."));

  it("la contraseña: lo dice, suelta a las otras pestañas y la hoja se puede cerrar", async () => {
    const user = openVos();
    await user.click(screen.getByRole("button", { name: "Cambiar la contraseña" }));
    const dialog = screen.getByRole<HTMLDialogElement>("dialog", { name: "Cambiar la contraseña" });
    await user.click(within(dialog).getByLabelText("Contraseña actual"));
    await user.paste("la-de-antes-1");
    await user.click(within(dialog).getByLabelText("Contraseña nueva"));
    await user.paste("caballo-verde-42");
    await user.click(within(dialog).getByRole("button", { name: "Guardar" }));
    await waitFor(() => expect(marks()).toHaveLength(1));

    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(await within(dialog).findByText(/no sé si llegó a guardarse/)).toBeInTheDocument();
    expect(marks()).toEqual([]);
    await user.click(within(dialog).getByRole("button", { name: "Cancelar" }));
    await waitFor(() => expect(screen.queryByLabelText("Contraseña nueva")).toBeNull());
  });

  it("cerrar las otras: lo dice y se puede volver a probar", async () => {
    const user = openVos();
    await user.click(screen.getByRole("button", { name: "Cerrar las de otros dispositivos" }));
    const ask = screen.getByRole("alertdialog");
    await user.click(
      within(ask)
        .getAllByRole("button", { name: /^Cerrar/ })
        .at(-1) as HTMLElement,
    );
    await waitFor(() => expect(marks()).toHaveLength(1));

    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect((await screen.findAllByText(/no sé si llegué a cerrarlas/)).length).toBeGreaterThan(0);
    expect(marks()).toEqual([]);
    expect(
      screen.getByRole("button", { name: "Cerrar las de otros dispositivos" }),
    ).not.toHaveAttribute("aria-disabled");
  });
});
