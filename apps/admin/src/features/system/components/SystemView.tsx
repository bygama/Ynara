"use client";

import type { ReactNode } from "react";
import { Block } from "@/components/ui/Block";
import { LoadError } from "@/components/ui/LoadError";
import { MODE_BY_ID, type ModeId } from "@/components/ui/modes";
import { Skeleton } from "@/components/ui/Skeleton";
import { lastFailure, PROBLEM_DETAIL, providerProblem } from "@/features/home/status";
import { cn } from "@/lib/cn";
import { relativeTime } from "@/lib/relativeTime";
import { fmtMs } from "@/lib/time";
import { useSystem } from "../hooks/useSystem";
import type { AdminSystemOutT, SystemLlmProviderT } from "../schemas";

/** Sistema: cada pieza con su estado, los modelos cargados y qué versión corre. */
export function SystemView() {
  const { data, isError, isFetching, refetch } = useSystem();

  if (isError) {
    return (
      <LoadError what="el estado del sistema" onRetry={() => refetch()} retrying={isFetching} />
    );
  }
  if (!data) return <Skeleton label="el estado del sistema" className="h-96" />;
  return <SystemStatus data={data} />;
}

export function SystemStatus({ data }: { data: AdminSystemOutT }) {
  const { guard, ai } = data;
  return (
    <div className="flex flex-col gap-10">
      {guard.is_prod_in_dev ? (
        <section
          role="alert"
          className="flex flex-col gap-1 rounded-[var(--radius-lg)] bg-[var(--color-error-soft)] p-6"
        >
          <h2 className="text-subtitle text-[var(--color-error)]">
            Este servidor de prueba usa la base real
          </h2>
          <p className="text-[var(--color-ink-deep)]">
            Está conectado a {guard.db_target}. Lo que se cambie desde acá les cambia los datos a
            las personas de verdad.
          </p>
        </section>
      ) : null}
      <Pieces data={data} />
      <div className="grid gap-10 lg:grid-cols-2 lg:gap-16">
        <Block title="Modelos de IA" note="Qué modelo hace cada trabajo.">
          <dl className="flex flex-col">
            {ai.llm.providers.flatMap((provider, i) =>
              provider.models.map(({ alias, model_id }) => (
                <Fact
                  key={`${provider.name}-${alias}`}
                  label={`${aliasLabel(alias)}${i === 0 ? "" : ", de respaldo"}`}
                >
                  {model_id}
                </Fact>
              )),
            )}
            <Fact label="Buscar recuerdos">{ai.embeddings.model}</Fact>
          </dl>
        </Block>
        <Version data={data} />
      </div>
    </div>
  );
}

const ALIAS_LABEL: Record<string, string> = {
  agente: "Usar herramientas",
  conversacional: "Charlar",
  clasificador: "Elegir el modo",
  consolidacion: "Guardar recuerdos",
};

/** Un modo con modelo propio llega con su id en `alias`. */
function aliasLabel(alias: string): string {
  const mode = MODE_BY_ID[alias as ModeId];
  return mode ? `Responder en ${mode.label}` : (ALIAS_LABEL[alias] ?? alias);
}

type State = "ok" | "bad" | "off";

/** Lo último que se supo del proveedor: sin eso, «responde» no dice si queda saldo. */
function providerState(provider: SystemLlmProviderT, fake: boolean): [State, string, string] {
  if (fake) return ["off", "De prueba", "Contesta un simulador, sin gastar."];
  const call = provider.last_call;
  const problem = providerProblem(provider, Date.now());
  const ago = (iso: string) => relativeTime(Date.parse(iso));
  if (problem !== null) {
    const since =
      lastFailure(call) && call?.last_error_at ? `Falló ${ago(call.last_error_at)}.` : "";
    return ["bad", PROBLEM_DETAIL[problem], since];
  }
  if (provider.status === "unconfigured") return ["off", "Sin configurar", ""];
  if (call?.last_ok_at) return ["ok", "Anda", `Contestó bien ${ago(call.last_ok_at)}.`];
  return ["ok", "Responde", "No sabemos si queda saldo: no hay una respuesta suya registrada."];
}

function Pieces({ data }: { data: AdminSystemOutT }) {
  const { services, ai } = data;
  const fake = ai.llm.backend === "fake";
  const { embeddings } = ai;
  const embeddingsState: Record<typeof embeddings.status, [State, string]> = {
    ok: ["ok", "Anda"],
    down: ["bad", "No responde"],
    unconfigured: ["off", embeddings.backend === "fake" ? "De prueba" : "Sin configurar"],
  };

  return (
    <Block title="Piezas">
      <ul className="flex flex-col rounded-[var(--radius-lg)] bg-[var(--color-bg)] px-4 py-2 shadow-soft sm:px-6">
        <Piece
          name="Base de datos"
          about="Cuentas, charlas y recuerdos. PostgreSQL."
          state={services.postgres.up ? "ok" : "bad"}
          status={services.postgres.up ? "Anda" : "No responde"}
          detail={services.postgres.up ? `Tardó ${fmtMs(services.postgres.latency_ms)}.` : ""}
        />
        <Piece
          name="Sesiones y topes"
          about="Quién entró y cuánto lleva usado hoy. Redis."
          state={services.redis.up ? "ok" : "bad"}
          status={services.redis.up ? "Anda" : "No responde"}
          detail={services.redis.up ? `Tardó ${fmtMs(services.redis.latency_ms)}.` : ""}
        />
        {ai.llm.providers.map((provider, i) => {
          const [state, status, detail] = providerState(provider, fake);
          return (
            <Piece
              key={provider.name}
              name={i === 0 ? "IA principal" : "IA de respaldo"}
              about={`La que contesta${i === 0 ? "" : " si falla la anterior"}: ${provider.name}, en ${provider.host}.`}
              state={state}
              status={status}
              detail={detail}
            />
          );
        })}
        {ai.llm.providers.length === 0 ? (
          <Piece
            name="IA"
            about="La que contesta."
            state={fake ? "off" : "bad"}
            status={fake ? "De prueba" : "Sin configurar"}
            detail={fake ? "Contesta un simulador, sin gastar." : "Falta cargar un proveedor."}
          />
        ) : null}
        {!fake && ai.llm.providers.length === 1 ? (
          <Piece
            name="IA de respaldo"
            about="La que contestaría si falla la principal."
            state="off"
            status="No hay"
            detail="Si la principal falla, el chat se queda sin respuesta."
          />
        ) : null}
        <Piece
          name="Búsqueda de recuerdos"
          about={`Encuentra qué sabe de cada persona.${embeddings.host ? ` En ${embeddings.host}.` : ""}`}
          state={embeddingsState[embeddings.status][0]}
          status={embeddingsState[embeddings.status][1]}
          detail=""
        />
      </ul>
    </Block>
  );
}

type PieceProps = { name: string; about: string; state: State; status: string; detail: string };

function Piece({ name, about, state, status, detail }: PieceProps) {
  return (
    <li className="grid gap-x-8 gap-y-1 border-t border-[var(--color-border)] py-4 first:border-t-0 md:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
      <div className="min-w-0">
        <h3 className="font-semibold text-[var(--color-ink-deep)]">{name}</h3>
        <p className="text-body-sm break-words text-[var(--color-ink-soft)]">{about}</p>
      </div>
      <div className="flex min-w-0 gap-3 tabular-nums">
        <span
          aria-hidden
          className={cn(
            "mt-1.5 h-3 w-3 shrink-0 rounded-full border-2",
            state === "ok" && "border-[var(--color-accent)] bg-[var(--color-accent)]",
            state === "bad" && "border-[var(--color-error)]",
            state === "off" && "border-[var(--color-border-strong)]",
          )}
        />
        <div className="min-w-0">
          <p
            className={cn(
              "text-[var(--color-ink)]",
              state === "bad" && "font-semibold text-[var(--color-error)]",
            )}
          >
            {status}
          </p>
          {detail ? <p className="text-body-sm text-[var(--color-ink-soft)]">{detail}</p> : null}
        </div>
      </div>
    </li>
  );
}

function Version({ data }: { data: AdminSystemOutT }) {
  const { guard, runtime } = data;
  const modes = runtime.modes.map((m) => MODE_BY_ID[m as ModeId]?.label ?? m);
  return (
    <Block title="Qué está corriendo" note="Para comparar con lo último que se publicó.">
      <dl className="flex flex-col">
        <Fact label="Entorno">{guard.active ? "Desarrollo" : "Producción"}</Fact>
        <Fact label="Base">{guard.db_target}</Fact>
        <Fact label="Versión">{runtime.build_version}</Fact>
        <Fact label="Última migración">{runtime.schema_head}</Fact>
        <Fact label="Modos">{modes.join(", ")}</Fact>
      </dl>
    </Block>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-6 border-t border-[var(--color-border)] py-3 first:border-t-0 first:pt-0">
      <dt className="shrink-0 text-[var(--color-ink-soft)]">{label}</dt>
      <dd className="min-w-0 break-words text-right tabular-nums text-[var(--color-ink)]">
        {children}
      </dd>
    </div>
  );
}
