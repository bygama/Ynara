"use client";

import type { AdminPlanOut } from "@ynara/shared-schemas";
import { type FormEvent, useId, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { cn } from "@/lib/cn";
import { endOfLocalDay, grantPremiumErrorCopy, useGrantPremium } from "../hooks/useGrantPremium";

const CONTROL_CLASS =
  "text-body-sm h-9 rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-bg)] px-3 text-[var(--color-ink)] transition-colors duration-[var(--duration-fast)] ease-[var(--ease-out-soft)] hover:border-[var(--color-border-strong)]";

const DATE_FORMAT = new Intl.DateTimeFormat("es-AR", { dateStyle: "medium" });

function resultCopy(result: AdminPlanOut): string {
  return result.plan === "premium" && result.premium_until
    ? `Listo: Premium hasta el ${DATE_FORMAT.format(new Date(result.premium_until))}.`
    : "Listo: la cuenta quedó en el plan gratuito.";
}

/**
 * «Dar Premium» (ADR-043): a mano, a una cuenta por su mail, hasta una fecha, o
 * quitárselo. Sirve con el cobro apagado (pruebas, cortesías). No muestra nada de la
 * cuenta: solo el plan que quedó.
 */
export function GrantPremiumForm() {
  const emailId = useId();
  const untilId = useId();
  const [email, setEmail] = useState("");
  const [until, setUntil] = useState("");
  const [localError, setLocalError] = useState<string | null>(null);
  const grant = useGrantPremium();

  function send(premiumUntil: string | null) {
    setLocalError(null);
    grant.mutate({ email: email.trim(), premium_until: premiumUntil });
  }

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!until) {
      setLocalError("Elegí hasta qué día.");
      return;
    }
    const iso = endOfLocalDay(until);
    if (new Date(iso).getTime() <= Date.now()) {
      setLocalError("La fecha tiene que ser a futuro.");
      return;
    }
    send(iso);
  };

  const message = localError ?? (grant.isError ? grantPremiumErrorCopy(grant.error) : null);

  return (
    <Card className="flex flex-col gap-5">
      <header className="flex flex-col gap-1">
        <h2 className="text-subtitle text-[var(--color-ink-deep)]">Dar Premium</h2>
        <p className="text-body-sm text-[var(--color-ink-soft)]">
          Más uso de chat y de voz por día, hasta la fecha que elijas. No pasa por Mercado Pago ni
          cobra nada.
        </p>
      </header>
      <form onSubmit={onSubmit} className="flex flex-wrap items-end gap-4">
        <label htmlFor={emailId} className="flex flex-col gap-1.5">
          <span className="text-caption text-[var(--color-ink-soft)]">Mail de la cuenta</span>
          <input
            id={emailId}
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            autoComplete="off"
            spellCheck={false}
            className={cn(CONTROL_CLASS, "w-64")}
          />
        </label>
        <label htmlFor={untilId} className="flex flex-col gap-1.5">
          <span className="text-caption text-[var(--color-ink-soft)]">Hasta</span>
          <input
            id={untilId}
            type="date"
            value={until}
            onChange={(e) => setUntil(e.target.value)}
            className={cn(CONTROL_CLASS, "tabular-nums")}
          />
        </label>
        <Button type="submit" disabled={grant.isPending}>
          {grant.isPending ? "Guardando…" : "Dar Premium"}
        </Button>
        <Button
          type="button"
          variant="ghost"
          disabled={grant.isPending || !email.trim()}
          onClick={() => send(null)}
        >
          Quitar Premium
        </Button>
      </form>
      <div aria-live="polite" className="text-body-sm">
        {message ? (
          <p className="text-[var(--color-error)]">{message}</p>
        ) : grant.data ? (
          <p className="text-[var(--color-ink-soft)]">{resultCopy(grant.data)}</p>
        ) : null}
      </div>
    </Card>
  );
}
