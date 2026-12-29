import type {
  AdminSystemOutT,
  AiErrorKindT,
  AiLastCallT,
  SystemLlmProviderT,
} from "@/features/system/schemas";
import type { AdminUsageOutT } from "@/features/usage/schemas";
import { budgetStatus, fmtUsd } from "@/features/usage/summary";
import { fmtInt, fmtMs } from "@/lib/time";

/** Cómo está Ynara, en una lectura: qué hay para mirar y cada pieza. Puro. */

export type StatusNode = { id: string; label: string; detail: string; state: "ok" | "bad" | "off" };
export type StatusIssue = { id: string; title: string; body: string; href: string; action: string };

const HOUR_MS = 60 * 60 * 1000;

/** El motivo si lo último que pasó con el proveedor fue un error; si no, `null`. */
export function lastFailure(call: AiLastCallT | null | undefined): AiErrorKindT | null {
  if (!call?.last_error_at) return null;
  const failedAt = Date.parse(call.last_error_at);
  if (call.last_ok_at && Date.parse(call.last_ok_at) >= failedAt) return null;
  return call.last_error_kind ?? "other";
}

/**
 * Lo que impide usar un proveedor ahora. Sin saldo o con la clave rechazada no se arregla
 * solo: vale hasta que vuelva a responder. Una falla suelta, solo durante la hora.
 */
export function providerProblem(
  provider: SystemLlmProviderT,
  now: number,
): AiErrorKindT | "down" | null {
  const failure = lastFailure(provider.last_call);
  if (failure === "no_credit" || failure === "auth") return failure;
  if (provider.status === "down") return "down";
  const failedAt = Date.parse(provider.last_call?.last_error_at ?? "");
  return failure && now - failedAt < HOUR_MS ? failure : null;
}

export const PROBLEM_DETAIL: Record<AiErrorKindT | "down", string> = {
  no_credit: "Sin saldo",
  auth: "Clave rechazada",
  rate_limit: "Pidió esperar",
  unavailable: "Falló recién",
  other: "Falló recién",
  down: "No responde",
};

/** Hay una respuesta buena registrada: sin eso, que responda no dice si queda saldo. */
function hasAnswered(provider: SystemLlmProviderT): boolean {
  return Boolean(provider.last_call?.last_ok_at);
}

const BACKUP_IMPACT = {
  works: "Mientras tanto contesta la de respaldo.",
  unknown:
    "Debería contestar la de respaldo, pero no sabemos si anda: no hay una respuesta suya registrada.",
  fails: "La de respaldo tampoco anda: hasta que se arregle, Ynara no puede contestar.",
  none: "No hay una de respaldo: hasta que se arregle, Ynara no puede contestar.",
} as const;

function providerIssue(
  problem: AiErrorKindT | "down",
  isMain: boolean,
  backup: keyof typeof BACKUP_IMPACT,
): Omit<StatusIssue, "id"> {
  const link = { href: "/sistema", action: "Ver en Sistema" };
  const name = isMain ? "La IA principal" : "La IA de respaldo";
  const impact = !isMain
    ? "Si la principal también falla, el chat se queda sin respuesta."
    : BACKUP_IMPACT[backup];
  switch (problem) {
    case "no_credit":
      return {
        title: `${name} se quedó sin saldo`,
        body: `Hay que cargar saldo o subir el tope de gasto en la cuenta del proveedor. ${impact} El aviso se va con la próxima respuesta que salga bien.`,
        ...link,
      };
    case "auth":
      return {
        title: `${name} rechazó la clave`,
        body: `Hay que revisar la clave cargada en el servidor. ${impact}`,
        ...link,
      };
    case "down":
      return { title: `${name} no responde`, body: impact, ...link };
    default:
      return {
        title: `${name} falló en la última hora`,
        body: `Su última respuesta fue un error y todavía no hubo otra que saliera bien. ${impact}`,
        ...link,
      };
  }
}

function aiStatus(system: AdminSystemOutT, now: number) {
  const { providers, backend } = system.ai.llm;
  const nodes: StatusNode[] = [];
  const issues: StatusIssue[] = [];
  if (backend === "fake") {
    nodes.push({ id: "ai", label: "IA", detail: "De prueba", state: "off" });
    return { nodes, issues };
  }
  if (providers.length === 0) {
    nodes.push({ id: "ai", label: "IA", detail: "Sin configurar", state: "bad" });
    issues.push({
      id: "ai",
      title: "No hay una IA cargada",
      body: "Falta configurar un proveedor en el servidor: hasta entonces, Ynara no puede contestar.",
      href: "/sistema",
      action: "Ver en Sistema",
    });
    return { nodes, issues };
  }
  const problems = providers.map((p) => providerProblem(p, now));
  const backups = providers.slice(1).filter((_, i) => problems[i + 1] === null);
  const backup =
    providers.length === 1
      ? "none"
      : backups.length === 0
        ? "fails"
        : backups.some(hasAnswered)
          ? "works"
          : "unknown";
  providers.forEach((provider, i) => {
    const isMain = i === 0;
    const id = `ai-${provider.name}`;
    const problem = problems[i] ?? null;
    const label = isMain ? "IA principal" : "IA de respaldo";
    if (problem === null) {
      const unset = provider.status === "unconfigured";
      const detail = unset ? "Sin configurar" : hasAnswered(provider) ? "Anda" : "Responde";
      nodes.push({ id, label, detail, state: unset ? "off" : "ok" });
      return;
    }
    nodes.push({ id, label, detail: PROBLEM_DETAIL[problem], state: "bad" });
    issues.push({ id, ...providerIssue(problem, isMain, backup) });
  });
  return { nodes, issues };
}

type Input = {
  system: AdminSystemOutT;
  /** Charlas terminadas que todavía no pasaron a la memoria. */
  backlog?: number;
  usage?: AdminUsageOutT;
  now?: number;
};

export function readStatus({ system, backlog, usage, now = Date.now() }: Input) {
  const { postgres, redis } = system.services;
  const nodes: StatusNode[] = [];
  const issues: StatusIssue[] = [];

  if (system.guard.is_prod_in_dev) {
    issues.push({
      id: "guard",
      title: "Este servidor de prueba usa la base real",
      body: "Lo que se cambie desde acá les cambia los datos a las personas de verdad.",
      href: "/sistema",
      action: "Ver en Sistema",
    });
  }

  nodes.push({
    id: "postgres",
    label: "Base de datos",
    detail: postgres.up ? fmtMs(postgres.latency_ms) : "No responde",
    state: postgres.up ? "ok" : "bad",
  });
  if (!postgres.up) {
    issues.push({
      id: "postgres",
      title: "La base de datos no responde",
      body: "Sin ella nadie puede entrar ni charlar.",
      href: "/sistema",
      action: "Ver en Sistema",
    });
  }
  nodes.push({
    id: "redis",
    label: "Sesiones y topes",
    detail: redis.up ? fmtMs(redis.latency_ms) : "No responde",
    state: redis.up ? "ok" : "bad",
  });
  if (!redis.up) {
    issues.push({
      id: "redis",
      title: "Redis no responde",
      body: "Guarda las sesiones y los topes de uso: puede fallar el ingreso y el chat.",
      href: "/sistema",
      action: "Ver en Sistema",
    });
  }

  const ai = aiStatus(system, now);
  nodes.push(...ai.nodes);
  issues.push(...ai.issues);

  const searchDown = system.ai.embeddings.status === "down";
  nodes.push({
    id: "memory",
    label: "Memoria",
    detail: searchDown
      ? "No puede buscar"
      : backlog === undefined
        ? "Responde"
        : backlog === 0
          ? "Al día"
          : `${fmtInt(backlog)} por guardar`,
    state: searchDown ? "bad" : "ok",
  });
  if (searchDown) {
    issues.push({
      id: "memory",
      title: "Ynara no puede buscar en sus recuerdos",
      body: "Sigue contestando, pero sin acordarse de lo que ya sabe de cada persona.",
      href: "/sistema",
      action: "Ver en Sistema",
    });
  }

  if (usage) {
    const { level, warnings } = budgetStatus(usage);
    // También avisa si lo que cruza el umbral son las llamadas sin costo informado.
    if (warnings.length > 0) {
      const budget = fmtUsd(usage.monthly_budget_usd * 1_000_000);
      issues.push({
        id: "budget",
        title:
          level === "over"
            ? `El gasto del mes llegó a los ${budget}`
            : level === "near"
              ? `El gasto del mes se acerca a los ${budget}`
              : `El gasto del mes podría acercarse a los ${budget}`,
        body: `${warnings.join(" ")} Es un aviso: no corta nada.`,
        href: "/gasto",
        action: "Ver el gasto",
      });
    }
  }

  const { backend, providers } = system.ai.llm;
  const [main] = providers;
  /** La principal responde, pero no hay una respuesta suya que diga si le queda saldo. */
  const creditUnknown =
    backend === "api" &&
    main !== undefined &&
    providerProblem(main, now) === null &&
    !hasAnswered(main);
  const singleProvider = backend === "api" && providers.length === 1;

  return { nodes, issues, creditUnknown, singleProvider, fakeAi: backend === "fake" };
}

const WORDS = ["cero", "una", "dos", "tres", "cuatro", "cinco"];

/** El título del Inicio. Solo dice que está todo andando si se pudo ver todo. */
export function statusHeadline(issues: number, complete = true): string {
  if (issues === 0) return complete ? "Está todo andando" : "Todo responde, pero falta un dato";
  if (issues === 1) return "Hay una cosa para mirar";
  return `Hay ${WORDS[issues] ?? issues} cosas para mirar`;
}
