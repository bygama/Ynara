import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { configureApi } from "@ynara/core/api";
import { qk } from "@ynara/core/query-keys";
import type { Action } from "@ynara/shared-schemas";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MessageActions, NOT_WIRED, undoPathOf } from "./MessageActions";

function action(
  name: string,
  args: Action["arguments"] = {},
  result: Action["result"] = { id: "x" },
  id = "a1",
): Action {
  return { id, name, arguments: args, result };
}

describe("MessageActions", () => {
  it("dice qué agendó con el título y el día que ya vienen en la acción", () => {
    render(
      <MessageActions
        actions={[
          action("calendar.create_event", {
            title: "Café con Carla",
            start_at: "2026-05-20T15:00:00Z",
          }),
        ]}
      />,
    );
    // La hora sale en la zona de quien lee: se chequea el día y la forma, no la hora exacta.
    expect(
      screen.getByText(/^Agendado: «Café con Carla», \S+ \d+ \S+, \d{2}:\d{2}\.$/),
    ).toBeVisible();
  });

  it("sin datos, la frase se acorta en vez de inventar", () => {
    render(<MessageActions actions={[action("calendar.create_event")]} />);
    expect(screen.getByText("Agendado.")).toBeInTheDocument();
  });

  it("un evento de día completo dice solo el día", () => {
    render(
      <MessageActions
        actions={[
          action("calendar.create_event", {
            title: "Feriado",
            start_at: "2026-05-25T12:00:00Z",
            all_day: true,
          }),
        ]}
      />,
    );
    expect(screen.getByText(/^Agendado: «Feriado», \S+ \d+ \S+\.$/)).toBeInTheDocument();
  });

  it("si la respuesta ya nombra lo que anotó, la fila saca el título y conserva el día", () => {
    render(
      <MessageActions
        answer={'Listo, "Comprar leche" quedó para mañana a las 9:00.'}
        actions={[
          action("task.create_task", {
            title: "Comprar leche",
            scheduled_at: "2026-12-10T12:00:00Z",
          }),
        ]}
      />,
    );
    expect(
      screen.getByText(/^Anotado en tus pendientes: \S+ \d+ \S+, \d{2}:\d{2}\.$/),
    ).toBeInTheDocument();
    expect(screen.queryByText(/«Comprar leche»/)).not.toBeInTheDocument();
  });

  it("si la respuesta ya nombra lo que anotó y no hay día, la fila dice solo qué pasó", () => {
    render(
      <MessageActions
        answer={'Listo, "Comprar leche" quedó anotada.'}
        actions={[action("task.create_task", { title: "Comprar leche" })]}
      />,
    );
    expect(screen.getByText("Anotado en tus pendientes.")).toBeInTheDocument();
  });

  it("una tarea que ya existía no dice «Anotado»: dice que ya estaba (#664)", () => {
    render(
      <MessageActions
        actions={[
          action("task.create_task", { title: "Pagar la luz" }, { id: "t1", created: false }),
        ]}
      />,
    );
    expect(screen.getByText("Ya estaba en tus pendientes: «Pagar la luz».")).toBeInTheDocument();
    expect(screen.queryByText(/Anotado/)).not.toBeInTheDocument();
  });

  it("lo que ya existía se cita con su título, no con el que se pidió", () => {
    render(
      <MessageActions
        actions={[
          action(
            "calendar.create_event",
            { title: "turno dentista" },
            { id: "e1", title: "Dentista", created: false },
          ),
          action(
            "task.create_task",
            { title: "luz" },
            { id: "t1", title: "Pagar la luz", created: false },
            "a2",
          ),
          action(
            "reminder.set",
            { text: "vitamina e" },
            { id: "r1", text: "Tomar vitamina E", created: false },
            "a3",
          ),
        ]}
      />,
    );
    expect(screen.getByText("Ya estaba en tu agenda: «Dentista».")).toBeInTheDocument();
    expect(screen.getByText("Ya estaba en tus pendientes: «Pagar la luz».")).toBeInTheDocument();
    expect(
      screen.getByText("Ya estaba guardado el recordatorio: «Tomar vitamina E»."),
    ).toBeInTheDocument();
  });

  it("un evento o un recordatorio que ya existían dicen que ya estaban", () => {
    render(
      <MessageActions
        actions={[
          action("calendar.create_event", { title: "Dentista" }, { id: "e1", created: false }),
          action("reminder.set", { text: "Llamar" }, { id: "r1", created: false }, "a2"),
        ]}
      />,
    );
    expect(screen.getByText("Ya estaba en tu agenda: «Dentista».")).toBeInTheDocument();
    expect(screen.getByText("Ya estaba guardado el recordatorio: «Llamar».")).toBeInTheDocument();
    expect(screen.queryByText(/Agendado|Recordatorio guardado/)).not.toBeInTheDocument();
  });

  it("un recordatorio que se repite dice cada cuánto y desde cuándo", () => {
    const saved = { id: "r1", remind_at: "2026-12-21T12:00:00Z", recurrence: "RRULE:FREQ=DAILY" };
    render(
      <MessageActions
        actions={[
          action("reminder.set", { text: "Pastilla" }, { ...saved, created: true }, "a"),
          action(
            "reminder.update",
            {},
            { ...saved, recurrence: "RRULE:FREQ=DAILY;UNTIL=20280227", text: "Agua" },
            "b",
          ),
          action(
            "reminder.update",
            { stop_repeating: true },
            { ...saved, recurrence: null, text: "Gotas", changed: true },
            "c",
          ),
        ]}
      />,
    );
    expect(
      screen.getByText(
        /^Recordatorio guardado: «Pastilla», todos los días a las \d\d:00, desde el lun 21 dic\.$/,
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        /«Agua», todos los días .*, desde el lun 21 dic, hasta el dom 27 feb 2028\.$/,
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/^Ya no se repite: «Gotas», última vez lun 21 dic, /),
    ).toBeInTheDocument();
  });

  it("el título se empareja sin tildes ni mayúsculas ni espacios de más", () => {
    render(
      <MessageActions
        answer="Listo, CAFE  con   carla quedó anotado."
        actions={[action("task.create_task", { title: "Café con Carla" })]}
      />,
    );
    expect(screen.getByText("Anotado en tus pendientes.")).toBeInTheDocument();
  });

  it("un título con caracteres especiales se empareja literal, sin romper la expresión", () => {
    render(
      <MessageActions
        answer="Listo, anoté Pagar (luz) + gas [urgente]? $50 como pendiente."
        actions={[action("task.create_task", { title: "Pagar (luz) + gas [urgente]? $50" })]}
      />,
    );
    expect(screen.getByText("Anotado en tus pendientes.")).toBeInTheDocument();
  });

  it("los caracteres especiales de un título no funcionan como patrón", () => {
    render(
      <MessageActions
        answer="Listo, anoté Pagar la luz."
        actions={[action("task.create_task", { title: "Pagar.*luz" })]}
      />,
    );
    expect(screen.getByText("Anotado en tus pendientes: «Pagar.*luz».")).toBeInTheDocument();
  });

  it("quien llega a «Deshacer» oye la frase entera aunque la fila sea la corta", () => {
    render(
      <MessageActions
        answer="Listo, Dentista quedó para el jueves."
        actions={[
          action(
            "calendar.create_event",
            { title: "Dentista", start_at: "2026-12-10T12:00:00Z" },
            { id: "e1", created: true },
          ),
        ]}
      />,
    );
    const undo = screen.getByRole("button", { name: "Deshacer" });
    expect(undo).toHaveAccessibleDescription(/^Agendado: «Dentista», \S+ \d+ \S+, \d{2}:\d{2}\.$/);
    expect(screen.getByText(/^Agendado: \S+ \d+ \S+, \d{2}:\d{2}\.$/)).toBeVisible();
  });

  it("con la fila entera «Deshacer» no lleva descripción de más", () => {
    render(
      <MessageActions
        answer="Listo."
        actions={[
          action("calendar.create_event", { title: "Dentista" }, { id: "e1", created: true }),
        ]}
      />,
    );
    expect(screen.getByRole("button", { name: "Deshacer" })).toHaveAccessibleDescription("");
  });

  it("si la respuesta no lo nombra, la fila conserva el título y el día", () => {
    render(
      <MessageActions
        answer="Listo."
        actions={[
          action("task.create_task", {
            title: "Comprar leche",
            scheduled_at: "2026-12-10T12:00:00Z",
          }),
        ]}
      />,
    );
    expect(
      screen.getByText(/^Anotado en tus pendientes: «Comprar leche», \S+ \d+ \S+, \d{2}:\d{2}\.$/),
    ).toBeInTheDocument();
  });

  it("un título que solo aparece dentro de otra palabra no cuenta como nombrado", () => {
    render(
      <MessageActions
        answer="Listo, quedó para marzo."
        actions={[action("task.create_task", { title: "Mar" })]}
      />,
    );
    expect(screen.getByText("Anotado en tus pendientes: «Mar».")).toBeInTheDocument();
  });

  it("dos acciones que se dirían igual conservan cada una su título", () => {
    render(
      <MessageActions
        answer="Anoté Comprar leche y Comprar pan."
        actions={[
          action("task.create_task", { title: "Comprar leche" }, { id: "t1" }, "a1"),
          action("task.create_task", { title: "Comprar pan" }, { id: "t2" }, "a2"),
        ]}
      />,
    );
    expect(screen.getByText("Anotado en tus pendientes: «Comprar leche».")).toBeInTheDocument();
    expect(screen.getByText("Anotado en tus pendientes: «Comprar pan».")).toBeInTheDocument();
  });

  it("una fila corta que se leería igual que otra fila entera conserva su título", () => {
    render(
      <MessageActions
        answer="Anoté Comprar leche."
        actions={[
          action("task.create_task", { title: "Comprar leche" }, { id: "t1" }, "a1"),
          action("task.create_task", {}, { id: "t2" }, "a2"),
        ]}
      />,
    );
    expect(screen.getByText("Anotado en tus pendientes: «Comprar leche».")).toBeInTheDocument();
    expect(screen.getByText("Anotado en tus pendientes.")).toBeInTheDocument();
  });

  it("dice qué guardó en la memoria", () => {
    render(<MessageActions actions={[action("memory.write", { content: "Me gusta Kubrick" })]} />);
    expect(screen.getByText("Guardado en tu memoria: «Me gusta Kubrick».")).toBeInTheDocument();
  });

  it.each([
    "calendar.create_event",
    "calendar.list_events",
    "task.create_task",
    "task.list_tasks",
    "reminder.set",
    "reminder.list",
    "memory.add",
    "memory.write",
    "memory.search",
    "memory.update",
    "memory.delete",
    "tool.desconocida",
  ])("un stub sin efecto (%s) no se cuenta como hecho", (name) => {
    render(<MessageActions actions={[action(name, { title: "Café" }, { status: "not_wired" })]} />);
    const line = screen.getByText(NOT_WIRED);
    expect(line).toHaveClass("text-[var(--color-ink-soft)]");
    expect(
      screen.queryByText(/agendado|anotado|guardado|actualizado|borrado|revisad|consultada|listo/i),
    ).toBeNull();
  });

  it("dos stubs sin efecto en el mismo turno lo dicen una vez", () => {
    render(
      <MessageActions
        actions={[
          action("calendar.create_event", {}, { status: "not_wired" }, "a"),
          action("task.create_task", {}, { status: "not_wired" }, "b"),
        ]}
      />,
    );
    expect(screen.getAllByText(NOT_WIRED)).toHaveLength(1);
  });

  it.each<[string, Action["result"]]>([
    ["calendar.list_events", { events: [] }],
    ["task.list_tasks", { tasks: [] }],
    ["reminder.list", { reminders: [] }],
    ["memory.search", { results: [{ id: "1" }] }],
    ["calendar.list_events", { error: { code: "e", message: "m" } }],
  ])("lo que solo miró (%s) no tiene fila: ya lo dice el registro del turno", (name, result) => {
    render(
      <MessageActions
        actions={[
          action(name, {}, result, "r"),
          action("calendar.create_event", { title: "Café" }, { id: "e1" }, "w"),
        ]}
      />,
    );
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
    expect(screen.getByText("Agendado: «Café».")).toBeInTheDocument();
  });

  it("si el turno solo miró, no hay lista", () => {
    const { container } = render(
      <MessageActions actions={[action("calendar.list_events", {}, { events: [] })]} />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("un recordatorio no promete avisar", () => {
    render(
      <MessageActions
        actions={[
          action("reminder.set", { text: "Llamar al dentista" }, { id: "r1", created: true }),
        ]}
      />,
    );
    expect(screen.getByText("Recordatorio guardado: «Llamar al dentista».")).toBeInTheDocument();
    expect(screen.queryByText(/aviso|avisar/i)).toBeNull();
  });

  it.each<[string, Action["arguments"], Action["result"], RegExp]>([
    [
      "calendar.update_event",
      { event_id: "e1", start_at: "2026-05-21T15:00:00Z" },
      { id: "e1", title: "Dentista", start_at: "2026-05-21T15:00:00Z", changed: true },
      /^Movido: «Dentista», \S+ \d+ \S+, \d{2}:\d{2}\.$/,
    ],
    [
      "calendar.update_event",
      { event_id: "e1", title: "Dentista 2" },
      { id: "e1", title: "Dentista 2", changed: true },
      /^Cambiado: «Dentista 2»\.$/,
    ],
    [
      "calendar.update_event",
      { event_id: "e1", title: "Dentista" },
      { id: "e1", title: "Dentista", changed: false },
      /^Ya estaba así: «Dentista»\.$/,
    ],
    [
      "calendar.delete_event",
      { event_id: "e1" },
      { deleted: { id: "e1", title: "Dentista", start_at: "2026-05-21T15:00:00Z" } },
      /^Borrado: «Dentista», \S+ \d+ \S+, \d{2}:\d{2}\.$/,
    ],
    [
      "task.complete_task",
      { task_id: "t1", status: "done" },
      { id: "t1", title: "Pagar la luz", status: "done", changed: true },
      /^Hecha: «Pagar la luz»\.$/,
    ],
    [
      "task.complete_task",
      { task_id: "t1", status: "pending" },
      { id: "t1", title: "Pagar la luz", status: "pending", changed: true },
      /^Reabierta: «Pagar la luz»\.$/,
    ],
    [
      "task.complete_task",
      { task_id: "t1", status: "done" },
      { id: "t1", title: "Pagar la luz", status: "done", changed: false },
      /^Ya estaba hecha: «Pagar la luz»\.$/,
    ],
    [
      "reminder.update",
      { reminder_id: "r1", when: "2026-05-21T15:00:00Z" },
      { id: "r1", text: "Llamar a mamá", remind_at: "2026-05-21T15:00:00Z", changed: true },
      /^Recordatorio cambiado: «Llamar a mamá», \S+ \d+ \S+, \d{2}:\d{2}\.$/,
    ],
    [
      "reminder.update",
      { reminder_id: "r1", when: "2026-05-21T15:00:00Z" },
      { id: "r1", text: "Llamar a mamá", remind_at: "2026-05-21T15:00:00Z", changed: false },
      /^Ya estaba así: «Llamar a mamá»\.$/,
    ],
    [
      "reminder.cancel",
      { reminder_id: "r1" },
      { deleted: { id: "r1", text: "Llamar a mamá" } },
      /^Cancelado: «Llamar a mamá»\.$/,
    ],
    [
      "task.delete_task",
      { task_id: "t1", confirmed: true },
      { deleted: { id: "t1", title: "Comprar pan", status: "pending" } },
      /^Borrada: «Comprar pan»\.$/,
    ],
  ])("dice qué hizo %s con lo que trae el resultado", (name, args, result, expected) => {
    render(<MessageActions actions={[action(name, args, result)]} />);
    expect(screen.getByText(expected)).toBeInTheDocument();
  });

  it.each([
    ["calendar.update_event", "No se pudo cambiar el evento."],
    ["calendar.delete_event", "No se pudo borrar el evento."],
    ["task.complete_task", "No se pudo actualizar la tarea."],
    ["task.delete_task", "No se pudo borrar la tarea."],
    ["reminder.update", "No se pudo cambiar el recordatorio."],
    ["reminder.cancel", "No se pudo cancelar el recordatorio."],
  ])("un %s que falló lo dice sin afirmar el cambio", (name, expected) => {
    render(
      <MessageActions
        actions={[action(name, {}, { error: { code: "not_found", message: "x" } })]}
      />,
    );
    expect(screen.getByText(expected)).toBeInTheDocument();
  });

  it.each([
    "calendar.delete_event",
    "task.delete_task",
    "reminder.cancel",
  ])("un %s que espera confirmación no dice que borró nada", (name) => {
    render(
      <MessageActions
        actions={[
          action(
            name,
            {},
            { status: "confirmation_required", action: name, target: { title: "Dentista" } },
          ),
        ]}
      />,
    );
    expect(screen.queryByRole("list")).toBeNull();
  });

  it("cae a una frase genérica para una acción desconocida", () => {
    render(<MessageActions actions={[action("tool.desconocida")]} />);
    expect(screen.getByText("Listo.")).toBeInTheDocument();
  });

  it("muestra el fallo (no un éxito inventado) cuando result trae error", () => {
    render(
      <MessageActions
        actions={[
          action(
            "calendar.create_event",
            { title: "Café" },
            { error: { code: "boom", message: "x" } },
          ),
        ]}
      />,
    );
    expect(screen.getByText("No se pudo agendar: «Café».")).toBeInTheDocument();
    expect(screen.queryByText(/^Agendado/)).not.toBeInTheDocument();
  });

  it("un cambio que espera confirmación no se cuenta como hecho", () => {
    const { container } = render(
      <MessageActions
        actions={[action("memory.delete", { id: "x" }, { status: "confirmation_required" })]}
      />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("un fallo de acción desconocida cae a la frase genérica de error", () => {
    render(
      <MessageActions actions={[action("tool.x", {}, { error: { code: "e", message: "m" } })]} />,
    );
    expect(screen.getByText("No se pudo completar la acción.")).toBeInTheDocument();
  });

  it("no renderiza nada si no hay acciones", () => {
    const { container } = render(<MessageActions actions={[]} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("expone la lista con un nombre accesible", () => {
    render(<MessageActions actions={[action("memory.write")]} />);
    expect(screen.getByRole("list", { name: /acciones que hizo ynara/i })).toBeInTheDocument();
  });

  it("mientras el turno se revela ocupa su lugar sin verse ni alcanzarse", () => {
    render(<MessageActions actions={[action("memory.write")]} pending />);
    const list = screen.getByRole("list", { hidden: true });
    expect(list).toHaveClass("invisible");
    expect(list).toHaveAttribute("inert");
  });
});

describe("MessageActions — deshacer", () => {
  function stubFetch(status: number) {
    const fetchImpl = vi.fn(async () => new Response(null, { status }));
    configureApi({ baseUrl: "http://api.test", getToken: () => null, fetchImpl });
    return fetchImpl;
  }

  afterEach(() => {
    configureApi({
      baseUrl: "http://localhost:8080",
      getToken: () => null,
      fetchImpl: (input, init) => fetch(input, init),
    });
  });

  it("se ofrece solo donde el backend sabe deshacer: un evento, una tarea o un recordatorio creados", () => {
    expect(undoPathOf(action("calendar.create_event", {}, { id: "e1", created: true }))).toBe(
      "/v1/events/e1",
    );
    expect(undoPathOf(action("task.create_task", {}, { id: "t1", created: true }))).toBe(
      "/v1/tasks/t1",
    );
    expect(undoPathOf(action("reminder.set", {}, { id: "r1", created: true }))).toBe(
      "/v1/reminders/r1",
    );
    // Sin `DELETE` en el backend, sin `id`, fallida o sin efecto: no.
    expect(undoPathOf(action("task.create_task", {}, { id: "t1" }))).toBeNull();
    expect(undoPathOf(action("memory.write", {}, { id: "m1" }))).toBeNull();
    expect(undoPathOf(action("calendar.create_event", {}, {}))).toBeNull();
    // Ya existía uno igual (la tool es idempotente) o el backend no dice si lo creó.
    expect(
      undoPathOf(action("calendar.create_event", {}, { id: "e1", created: false })),
    ).toBeNull();
    expect(undoPathOf(action("reminder.set", {}, { id: "r1" }))).toBeNull();
    expect(
      undoPathOf(action("calendar.create_event", {}, { error: { code: "e", message: "m" } })),
    ).toBeNull();
    expect(
      undoPathOf(
        action("calendar.create_event", {}, { id: "e1", created: true, status: "not_wired" }),
      ),
    ).toBeNull();
  });

  it("una tarea movida en dos pasos no ofrece «Deshacer»: la anterior ya se borró", () => {
    const created = action("task.create_task", { title: "Luz" }, { id: "t2", created: true });
    const removed = (result: Action["result"]) =>
      action("task.delete_task", { task_id: "t1" }, result, "a2");
    const { rerender } = render(
      <MessageActions actions={[created, removed({ deleted: { id: "t1", title: "Luz" } })]} />,
    );
    expect(screen.queryByRole("button", { name: "Deshacer" })).not.toBeInTheDocument();
    // Si el borrado quedó esperando confirmación, la nueva se puede deshacer.
    rerender(<MessageActions actions={[created, removed({ status: "confirmation_required" })]} />);
    expect(screen.getByRole("button", { name: "Deshacer" })).toBeInTheDocument();
  });

  it("«Deshacer» borra lo agendado y la fila dice «Deshecho.»", async () => {
    const fetchImpl = stubFetch(204);
    render(
      <MessageActions
        actions={[action("calendar.create_event", { title: "Café" }, { id: "e1", created: true })]}
      />,
    );
    await userEvent.setup().click(screen.getByRole("button", { name: "Deshacer" }));
    const done = await screen.findByRole("button", { name: "Deshecho." });
    expect(done).toHaveAttribute("aria-disabled", "true");
    // El foco no se cae: es el mismo botón.
    expect(done).toHaveFocus();
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("http://api.test/v1/events/e1");
    expect(init.method).toBe("DELETE");
  });

  it("«Deshacer» una tarea anotada refresca Hoy", async () => {
    const fetchImpl = stubFetch(204);
    const client = new QueryClient();
    const invalidate = vi.spyOn(client, "invalidateQueries");
    render(
      <QueryClientProvider client={client}>
        <MessageActions
          actions={[action("task.create_task", { title: "Pan" }, { id: "t1", created: true })]}
        />
      </QueryClientProvider>,
    );
    await userEvent.setup().click(screen.getByRole("button", { name: "Deshacer" }));
    expect(await screen.findByRole("button", { name: "Deshecho." })).toBeInTheDocument();
    const [url] = fetchImpl.mock.calls[0] as unknown as [string];
    expect(url).toBe("http://api.test/v1/tasks/t1");
    const keys = invalidate.mock.calls.map(([filters]) => filters?.queryKey);
    expect(keys).toEqual(
      expect.arrayContaining([qk.today.tasks(), qk.today.suggestions(), qk.today.recap()]),
    );
  });

  it("si el borrado falla, lo dice y deja reintentar", async () => {
    const fetchImpl = stubFetch(500);
    const user = userEvent.setup();
    render(
      <MessageActions
        actions={[action("reminder.set", { text: "Llamar" }, { id: "r1", created: true })]}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Deshacer" }));
    const retry = await screen.findByRole("button", { name: "No se pudo deshacer. Reintentar" });
    fetchImpl.mockImplementation(async () => new Response(null, { status: 204 }));
    await user.click(retry);
    expect(await screen.findByRole("button", { name: "Deshecho." })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Deshecho."));
  });

  it("si ya no existe (404), lo dice sin afirmar que se deshizo", async () => {
    stubFetch(404);
    render(
      <MessageActions
        actions={[action("calendar.create_event", { title: "Café" }, { id: "e1", created: true })]}
      />,
    );
    await userEvent.setup().click(screen.getByRole("button", { name: "Deshacer" }));
    const gone = await screen.findByRole("button", { name: "Ya no existe." });
    expect(gone).toHaveAttribute("aria-disabled", "true");
    expect(gone).toHaveFocus();
    expect(screen.queryByText("Deshecho.")).toBeNull();
  });

  it("el lector oye el resultado recién cuando responde el borrado, no al tocar", async () => {
    let answer: (response: Response) => void = () => {};
    const fetchImpl = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
    );
    configureApi({ baseUrl: "http://api.test", getToken: () => null, fetchImpl });
    render(
      <MessageActions
        actions={[action("calendar.create_event", { title: "Café" }, { id: "e1", created: true })]}
      />,
    );
    await userEvent.setup().click(screen.getByRole("button", { name: "Deshacer" }));
    // A la vista ya dice «Deshecho.» (optimista); la región viva todavía calla.
    expect(screen.getByRole("button", { name: "Deshecho." })).toBeInTheDocument();
    const live = screen.getByRole("status");
    expect(live).toBeEmptyDOMElement();

    answer(new Response(null, { status: 404 }));
    await waitFor(() => expect(live).toHaveTextContent("Ya no existe."));
  });

  it("una acción fallida no ofrece deshacer", () => {
    render(
      <MessageActions
        actions={[action("calendar.create_event", {}, { error: { code: "e", message: "m" } })]}
      />,
    );
    expect(screen.queryByRole("button", { name: "Deshacer" })).toBeNull();
  });
});
