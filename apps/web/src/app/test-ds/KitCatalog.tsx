"use client";

import { type ReactNode, useId, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import {
  ActionMenu,
  AnimatedList,
  AnimatedNumber,
  Banner,
  Button,
  ButtonLink,
  type ButtonState,
  CalendarPicker,
  Checkbox,
  Chip,
  ChipGroup,
  Combobox,
  ConfirmModal,
  Disclosure,
  DragSheet,
  DurationField,
  EmptyState,
  Field,
  focusFirstError,
  Input,
  KIT_ICON_NAMES,
  KitIcon,
  LoadError,
  Menu,
  type MenuEntry,
  Meter,
  PASSWORD_REQUIREMENTS,
  PasswordField,
  Popover,
  RadioGroup,
  RepeatField,
  Row,
  RowList,
  Segmented,
  Select,
  Skeleton,
  SwipeRow,
  Switch,
  Tabs,
  Textarea,
  TimePicker,
  Tooltip,
  useToast,
  YnaraDiamond,
} from "@/components/kit";
import { useReducedMotion } from "@/hooks/useReducedMotion";
import { startViewTransition } from "@/lib/viewTransition";
import { useA11yStore } from "@/stores/a11y";
import { useThemeStore } from "@/stores/theme";

/** Una fecha fija, para que las capturas salgan siempre iguales. */
const NOW = new Date(2027, 0, 5, 10, 20);

const MODES = [
  { value: "estudio", label: "Estudio", hint: "Apuntes y parciales" },
  { value: "vida", label: "Vida", hint: "La casa y los trámites" },
  { value: "bienestar", label: "Bienestar", disabled: true },
] as const;
type Mode = (typeof MODES)[number]["value"];

const CITIES = [
  "Bahía Blanca",
  "Buenos Aires",
  "Córdoba",
  "La Plata",
  "Mar del Plata",
  "Mendoza",
  "Neuquén",
  "Rosario",
  "Salta",
  "San Juan",
  "Santa Fe",
  "Tucumán",
].map((label) => ({ value: label, label }));

function Section({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section className="y-section" aria-labelledby={id}>
      <h2 id={id} className="y-subtitle">
        {title}
      </h2>
      {children}
    </section>
  );
}

const Line = ({ children }: { children: ReactNode }) => (
  <div className="flex flex-wrap items-center gap-2">{children}</div>
);

function Buttons() {
  const [state, setState] = useState<ButtonState>("idle");
  const save = () => {
    setState("loading");
    window.setTimeout(() => setState("done"), 1400);
    window.setTimeout(() => setState("idle"), 2800);
  };
  return (
    <Section title="Botones">
      {(["md", "sm"] as const).map((size) => (
        <Line key={size}>
          <Button size={size} variant="primary">
            Guardar
          </Button>
          <Button size={size}>Cancelar</Button>
          <Button size={size} variant="quiet">
            Ahora no
          </Button>
          <Button size={size} variant="danger" icon="borrar">
            Borrar
          </Button>
          <Button size={size} variant="primary" disabled>
            Apagado
          </Button>
          <ButtonLink size={size} href="#botones" icon="flecha">
            Enlace
          </ButtonLink>
        </Line>
      ))}
      <Line>
        {(["primary", "ghost", "danger"] as const).map((variant) => (
          <span key={variant} className="flex gap-2">
            <Button variant={variant} state="loading">
              Guardar
            </Button>
            <Button variant={variant} state="done">
              Guardar
            </Button>
          </span>
        ))}
        <Button variant="primary" icon="check" state={state} onClick={save}>
          Probar el ciclo
        </Button>
      </Line>
    </Section>
  );
}

function Fields() {
  const reduced = useReducedMotion();
  const form = useRef<HTMLFormElement>(null);
  const { register, handleSubmit, formState } = useForm({
    shouldFocusError: false,
    defaultValues: { title: "", note: "", password: "" },
  });
  const { errors } = formState;
  return (
    <Section title="Campos">
      <Input label="Normal" hint="Con una ayuda corta" placeholder="Dentista" />
      <Input label="Con error" defaultValue="ana@" error="Falta lo que va después de la arroba." />
      <Input label="Apagado" defaultValue="No se puede cambiar" disabled />
      <Textarea label="Con contador" counter={80} defaultValue="Llevar los estudios." rows={3} />
      <form
        ref={form}
        noValidate
        className="grid gap-4"
        onSubmit={handleSubmit(
          () => {},
          () => focusFirstError(form.current, { reduced }),
        )}
      >
        <Input
          label="Título"
          error={errors.title?.message}
          {...register("title", { required: "Ponele un título." })}
        />
        <PasswordField
          label="Contraseña nueva"
          autoComplete="new-password"
          requirements={PASSWORD_REQUIREMENTS}
          error={errors.password?.message}
          {...register("password", { required: "Escribí una contraseña." })}
        />
        <Line>
          <Button type="submit" variant="primary">
            Mandar vacío para ver el error
          </Button>
        </Line>
      </form>
    </Section>
  );
}

function Choices() {
  const [one, setOne] = useState<Mode | null>("estudio");
  const [many, setMany] = useState<Mode[]>(["vida"]);
  const [on, setOn] = useState(true);
  const [when, setWhen] = useState<"antes" | "nunca" | null>("antes");
  const [size, setSize] = useState<"s" | "m" | "l">("m");
  const [tags, setTags] = useState(["Facultad", "Casa"]);
  return (
    <Section title="Elegir">
      <Field group label="De a uno">
        {(c) => (
          <ChipGroup
            aria-labelledby={c["aria-labelledby"]}
            options={MODES}
            value={one}
            onChange={setOne}
          />
        )}
      </Field>
      <Field group label="De a varios" error={many.length ? null : "Elegí al menos uno."}>
        {(c) => (
          <ChipGroup
            multiple
            aria-labelledby={c["aria-labelledby"]}
            aria-describedby={c["aria-describedby"]}
            options={MODES}
            value={many}
            onChange={setMany}
          />
        )}
      </Field>
      <Line>
        {tags.map((tag) => (
          <Chip
            key={tag}
            removeLabel={`Quitar ${tag}`}
            onRemove={() => setTags((all) => all.filter((t) => t !== tag))}
          >
            {tag}
          </Chip>
        ))}
        <Chip onClick={() => setTags(["Facultad", "Casa"])}>Volver a ponerlos</Chip>
        <Chip pressed={on} onClick={() => setOn(!on)}>
          Se prende
        </Chip>
      </Line>
      <Segmented
        label="Tamaño"
        options={[
          { value: "s", label: "Chico" },
          { value: "m", label: "Medio" },
          { value: "l", label: "Grande" },
        ]}
        value={size}
        onChange={setSize}
      />
      <Line>
        <Switch label="Avisos" checked={on} onChange={setOn} />
        <Switch label="Ocupado" checked busy onChange={() => {}} />
        <Switch label="Apagado" checked={false} disabled onChange={() => {}} />
      </Line>
      <div>
        <Checkbox label="Todo el día" hint="Sin hora de inicio" defaultChecked />
        <Checkbox label="Con error" aria-invalid />
        <Checkbox label="No disponible" disabled />
      </div>
      <RadioGroup
        label="Cuándo avisar"
        value={when}
        onChange={setWhen}
        options={[
          { value: "antes", label: "Un rato antes", hint: "15 minutos" },
          { value: "nunca", label: "Nunca" },
        ]}
      />
    </Section>
  );
}

function RowsAndStates() {
  const [done, setDone] = useState(false);
  return (
    <>
      <Section title="Filas">
        <RowList label="Filas de ejemplo">
          <Row
            title="Un enlace"
            sub="Lleva a otra pantalla"
            href="#filas"
            trailing={<KitIcon name="flecha" size={16} />}
          />
          <Row title="Pagar la luz" checked={done} onClick={() => setDone(!done)} />
          <Row
            title="Con botones al lado"
            leading={<i className="y-dot" aria-hidden />}
            onClick={() => {}}
            actions={
              <button type="button" className="y-icon-btn" aria-label="Borrar la fila">
                <KitIcon name="borrar" size={18} />
              </button>
            }
          />
          <Row
            wrap
            title="Un título largo que en una pantalla angosta sigue en el renglón de abajo en vez de cortarse"
          />
          <Row title="Apagada" disabled onClick={() => {}} />
        </RowList>
      </Section>
      <Section title="Vacío, error y carga">
        <EmptyState
          title="No hay nada para hoy."
          action={
            <Button size="sm" variant="primary">
              Agendar algo
            </Button>
          }
        >
          Un día libre.
        </EmptyState>
        <LoadError
          title="No pude traer tu agenda."
          onRetry={() => new Promise((resolve) => window.setTimeout(resolve, 1400))}
        />
        {(["row", "card", "thread", "sheet"] as const).map((kind) => (
          <Skeleton key={kind} kind={kind} label="Trayendo lo de ejemplo…" />
        ))}
      </Section>
      <Section title="Medidor">
        <Meter label="Chat" value={12} max={30} valueText="12 de 30" />
        <Meter
          label="Voz"
          value={30}
          max={30}
          valueText="30 de 30"
          notice="Llegaste al límite de hoy. Se renueva mañana."
        />
      </Section>
    </>
  );
}

function Floating({ where }: { where: string }) {
  const toast = useToast();
  const [mode, setMode] = useState<Mode | null>(null);
  const [city, setCity] = useState<string | null>("Rosario");
  const said = (text: string) => () => {
    toast(text);
  };
  const items: MenuEntry[] = [
    { label: "Editar", icon: "editar", shortcut: "E", onSelect: said("Editar.") },
    { label: "Posponer", hint: "Para mañana a la misma hora", onSelect: said("Posponer.") },
    { label: "Compartir", disabled: true, onSelect: () => {} },
    "separator",
    { label: "Borrar", icon: "borrar", danger: true, onSelect: said("Borrar.") },
  ];
  return (
    <>
      <Line>
        <Tooltip text="Buscar" shortcut="Ctrl K">
          <button type="button" className="y-icon-btn" aria-label="Buscar">
            <KitIcon name="buscar" />
          </button>
        </Tooltip>
        <Tooltip text="Se borra en 30 días">
          <Button>Con ayuda</Button>
        </Tooltip>
        <Menu
          label={`Acciones ${where}`}
          items={items}
          trigger={(props) => <Button {...props}>Menú</Button>}
        />
        <Popover
          label="Un vistazo"
          align="end"
          trigger={(props) => <Button {...props}>Panel</Button>}
        >
          {(close) => (
            <div className="grid gap-4">
              <p>Dentista, mañana a las 9:30.</p>
              <Button size="sm" onClick={close}>
                Listo
              </Button>
            </div>
          )}
        </Popover>
      </Line>
      <Field label="Modo">
        {(c) => <Select {...c} label="Modo" options={MODES} value={mode} onChange={setMode} />}
      </Field>
      <Field label="Ciudad" hint="Con búsqueda">
        {(c) => (
          <Combobox
            {...c}
            label="Ciudad"
            searchLabel="Buscar una ciudad"
            options={CITIES}
            value={city}
            onChange={setCity}
          />
        )}
      </Field>
      <ActionMenu label={`Acciones de la ficha ${where}`} items={items}>
        <Row
          title="Clic derecho o apretar largo acá"
          sub="También con la tecla de menú"
          onClick={() => {}}
        />
      </ActionMenu>
    </>
  );
}

function Dates() {
  const [day, setDay] = useState<Date | null>(new Date(2027, 0, 14));
  const [time, setTime] = useState<string | null>("09:30");
  const [duration, setDuration] = useState<number | null>(60);
  const [rule, setRule] = useState<string | null>("RRULE:FREQ=WEEKLY;BYDAY=TU,TH");
  const [odd, setOdd] = useState<string | null>("RRULE:FREQ=MONTHLY;BYMONTHDAY=5");
  const start = new Date(2027, 0, day?.getDate() ?? 5, ...(time ?? "09:00").split(":").map(Number));
  return (
    <Section title="Fecha, hora y repetición">
      <CalendarPicker
        value={day}
        onChange={setDay}
        now={NOW}
        busy={(d) => (d.getDate() % 6 === 0 ? 2 : 0)}
      />
      <TimePicker label="Hora" value={time} onChange={setTime} />
      <DurationField label="Dura" value={duration} onChange={setDuration} start={start} />
      <RepeatField value={rule} onChange={setRule} start={NOW} now={NOW} />
      <RepeatField
        label="Con una regla que no está en la lista"
        value={odd}
        onChange={setOdd}
        start={NOW}
        now={NOW}
      />
    </Section>
  );
}

function Moving() {
  const [items, setItems] = useState(["Comprar pan", "Llamar al banco", "Regar las plantas"]);
  const [added, setAdded] = useState(0);
  const remove = (item: string) => setItems((all) => all.filter((i) => i !== item));
  return (
    <Section title="Listas y números que se mueven">
      <Line>
        <Button
          size="sm"
          icon="nuevo"
          onClick={() => {
            setAdded(added + 1);
            setItems([`Pendiente nuevo ${added + 1}`, ...items]);
          }}
        >
          Agregar
        </Button>
        <Button size="sm" onClick={() => setItems([...items].reverse())}>
          Dar vuelta
        </Button>
        <span>
          Quedan <AnimatedNumber value={items.length} announce />
        </span>
      </Line>
      <AnimatedList label="Pendientes de ejemplo" items={items} itemKey={(i) => i}>
        {(item) => (
          <SwipeRow
            right={{ label: "Listo", icon: "check", run: () => remove(item) }}
            left={{ label: "Mañana", icon: "historial", run: () => remove(item) }}
          >
            <Row
              title={item}
              actions={
                <button
                  type="button"
                  className="y-icon-btn"
                  aria-label={`Completar «${item}»`}
                  onClick={() => remove(item)}
                >
                  <KitIcon name="check" size={18} />
                </button>
              }
            />
          </SwipeRow>
        )}
      </AnimatedList>
      {items.length ? null : (
        <EmptyState
          title="No queda nada."
          action={
            <Button size="sm" onClick={() => setItems(["Comprar pan", "Llamar al banco"])}>
              Volver a empezar
            </Button>
          }
        />
      )}
    </Section>
  );
}

function More() {
  const toast = useToast();
  const [offline, setOffline] = useState(true);
  const [paused, setPaused] = useState(true);
  const [tab, setTab] = useState<"cuenta" | "avisos">("cuenta");
  const [sheet, setSheet] = useState(false);
  const [modal, setModal] = useState(false);
  return (
    <>
      <Section title="Franja de aviso">
        <Banner
          items={[
            offline && {
              id: "red",
              text: "Estás sin conexión. Lo que escribas se manda cuando vuelva.",
              tone: "error",
              onDismiss: () => setOffline(false),
            },
            paused && {
              id: "memoria",
              text: "La memoria está en pausa.",
              action: { label: "Reanudar", run: () => setPaused(false) },
            },
          ]}
        />
        <Line>
          <Button
            size="sm"
            onClick={() => {
              setOffline(true);
              setPaused(true);
            }}
          >
            Mostrar de nuevo
          </Button>
        </Line>
      </Section>
      <Section title="Mostrar más y pestañas">
        <Disclosure summary="Ver los pasos">Busqué en tu agenda y encontré un hueco.</Disclosure>
        <Tabs
          label="Ajustes de ejemplo"
          value={tab}
          onChange={setTab}
          tabs={[
            { value: "cuenta", label: "Cuenta", content: <p>Tu mail y tu contraseña.</p> },
            { value: "avisos", label: "Avisos", content: <p>Cuándo te escribo.</p> },
          ]}
        />
      </Section>
      <Section title="Hojas, modales y avisos">
        <Line>
          <Button onClick={() => setSheet(true)}>Abrir una hoja</Button>
          <Button onClick={() => setModal(true)}>Abrir un modal</Button>
          <Button onClick={() => toast("Listo.", { action: { label: "Deshacer", run: () => {} } })}>
            Mostrar un aviso
          </Button>
        </Line>
        <DragSheet
          open={sheet}
          onClose={() => setSheet(false)}
          title="Lo que flota, en una hoja"
          eyebrow="Escape cierra lo de arriba, no la hoja"
          footer={<Button onClick={() => setSheet(false)}>Listo</Button>}
        >
          <Floating where="de la hoja" />
          <TimePicker label="Hora" value={null} onChange={() => {}} />
        </DragSheet>
        <ConfirmModal
          open={modal}
          onClose={() => setModal(false)}
          onConfirm={() => {}}
          title="¿Borrar el evento?"
          text="Lo podés recuperar durante 30 días."
          confirm="Borrar"
          danger
        />
      </Section>
      <Section title="Identidad e íconos">
        <Line>
          {(["idle", "rest", "listening", "thinking", "speaking"] as const).map((state) => (
            <YnaraDiamond key={state} state={state} size={44} />
          ))}
        </Line>
        <div className="flex flex-wrap gap-4">
          {KIT_ICON_NAMES.map((name) => (
            <span key={name} className="y-note grid w-16 justify-items-center gap-1">
              <KitIcon name={name} />
              {name}
            </span>
          ))}
        </div>
      </Section>
    </>
  );
}

/**
 * El catálogo del kit: cada pieza con sus estados, para revisarla sin armar datos y para
 * comparar capturas. Al sumar una pieza al kit, va también acá.
 */
export function KitCatalog({ logos }: { logos: ReactNode }) {
  const dark = useThemeStore((s) => s.theme) === "dark";
  const toggleTheme = useThemeStore((s) => s.toggleTheme);
  const motion = useA11yStore((s) => s.motion);
  return (
    <main className="mx-auto grid w-full max-w-[720px] grid-cols-[minmax(0,1fr)] gap-10 px-4 py-10">
      <header className="y-head">
        <h1 className="y-title">El kit de Ynara</h1>
        <Line>
          <Button
            icon={dark ? "luna" : "sol"}
            aria-label="Cambiar tema"
            aria-pressed={dark}
            onClick={() => startViewTransition(toggleTheme)}
          >
            {dark ? "Tema: Noche" : "Tema: Marfil"}
          </Button>
          <Chip
            pressed={motion === "reduce"}
            onClick={() =>
              useA11yStore.setState({ motion: motion === "reduce" ? "auto" : "reduce" })
            }
          >
            Menos movimiento
          </Chip>
        </Line>
      </header>
      <Buttons />
      <Fields />
      <Choices />
      <RowsAndStates />
      <Section title="Lo que flota">
        <Floating where="de la página" />
      </Section>
      <Dates />
      <Moving />
      <More />
      <Section title="Marca">{logos}</Section>
    </main>
  );
}
