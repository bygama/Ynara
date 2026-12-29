"use client";

import { type BillingMe, useCheckout } from "@ynara/core/features/billing";
import { CheckoutInSchema } from "@ynara/shared-schemas";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/kit/Button";
import { DragSheet } from "@/components/kit/DragSheet";
import { focusFirstError, Input } from "@/components/kit/Field";
import { openCheckout } from "@/features/billing/checkout";
import {
  BILLING_OFF_TEXT,
  checkoutErrorText,
  formatPrice,
  isCheckoutUrl,
  minutesText,
  premiumChatText,
} from "@/features/billing/copy";
import { useReducedMotion } from "@/hooks/useReducedMotion";
import { PremiumName } from "./parts";

type Props = {
  open: boolean;
  onClose: () => void;
  /** Con el plan gratuito: su tope de voz es el de la columna «Gratuito». */
  me: BillingMe;
  /** El mail de la cuenta, para prellenar el de Mercado Pago. */
  accountEmail: string | undefined;
};

/**
 * El paywall del diseño nuevo (ADR-043): el gratuito y Premium lado a lado, cuánto sale y
 * el pago con Mercado Pago. Premium es solo más uso por día; las funciones son las mismas.
 * Con el cobro apagado no hay botón: dice que todavía no se puede pagar.
 */
export function PremiumSheet({ open, onClose, me, accountEmail }: Props) {
  const formId = useId();
  const form = useRef<HTMLFormElement>(null);
  const reduced = useReducedMotion();
  const checkout = useCheckout();
  const [email, setEmail] = useState(accountEmail ?? "");
  const [error, setError] = useState<string | null>(null);
  // Ya salió para Mercado Pago (la app se va): el botón espera.
  const [leaving, setLeaving] = useState(false);
  const { reset } = checkout;

  // Cada vez que se abre, arranca del mail de la cuenta, sin el error ni la espera anterior.
  useEffect(() => {
    if (!open) return;
    setEmail(accountEmail ?? "");
    setError(null);
    setLeaving(false);
    reset();
  }, [open, accountEmail, reset]);

  // Volver atrás desde Mercado Pago puede restaurar la página tal como quedó (bfcache):
  // el botón no queda esperando.
  useEffect(() => {
    const onShow = (event: PageTransitionEvent) => {
      if (event.persisted) setLeaving(false);
    };
    window.addEventListener("pageshow", onShow);
    return () => window.removeEventListener("pageshow", onShow);
  }, []);

  const pending = checkout.isPending || leaving;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (pending) return;
    const value = email.trim();
    const parsed = CheckoutInSchema.safeParse(value ? { payer_email: value } : {});
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "Revisá el mail.");
      focusFirstError(form.current, { reduced });
      return;
    }
    setError(null);
    try {
      const { init_point } = await checkout.mutateAsync(parsed.data);
      if (!isCheckoutUrl(init_point, window.location.origin)) {
        setError("No pude abrir el pago. Probá de nuevo.");
        return;
      }
      setLeaving(true);
      openCheckout(init_point);
    } catch (failure) {
      setError(checkoutErrorText(failure));
    }
  }

  return (
    <DragSheet
      open={open}
      onClose={onClose}
      title="Premium"
      footer={
        me.billing_enabled ? (
          <Button
            type="submit"
            form={formId}
            variant="primary"
            state={pending ? "loading" : "idle"}
            loadingText="Abriendo Mercado Pago…"
          >
            Ir a Mercado Pago
          </Button>
        ) : undefined
      }
    >
      <div className="y-vos-pay-head">
        <PlanComparison me={me} />
        <p>
          <span className="y-tnum">{formatPrice(me.price_ars)}</span> por mes
          {me.billing_enabled ? ", con Mercado Pago. Te das de baja cuando quieras." : "."}
        </p>
      </div>
      {me.billing_enabled ? (
        <form ref={form} id={formId} onSubmit={submit} noValidate>
          <Input
            label="Mail de Mercado Pago"
            hint="Tiene que ser el de la cuenta de Mercado Pago con la que vas a pagar."
            error={error}
            type="email"
            inputMode="email"
            autoComplete="email"
            spellCheck={false}
            value={email}
            // Vacío, se usa el de la cuenta: se ve cuál.
            placeholder={accountEmail}
            maxLength={254}
            onChange={(event) => {
              setEmail(event.target.value);
              setError(null);
            }}
          />
        </form>
      ) : (
        <p>{BILLING_OFF_TEXT}</p>
      )}
    </DragSheet>
  );
}

/** Gratuito y Premium, con lo que trae cada uno por día. Los números vienen de la API. */
function PlanComparison({ me }: { me: BillingMe }) {
  return (
    <table className="y-vos-compare">
      <caption className="sr-only">Gratuito y Premium, comparados</caption>
      <thead>
        <tr>
          <td />
          <th scope="col">Gratuito</th>
          <th scope="col">
            <PremiumName />
          </th>
        </tr>
      </thead>
      <tbody>
        <tr>
          <th scope="row">Chat por día</th>
          <td>Lo normal</td>
          <td>{premiumChatText(me.premium_usage.chat_multiplier)}</td>
        </tr>
        <tr>
          <th scope="row">Voz por día</th>
          <td>{minutesText(me.usage.voice_minutes_limit)}</td>
          <td>{minutesText(me.premium_usage.voice_minutes_limit)}</td>
        </tr>
        <tr>
          <th scope="row">Agenda, memoria y modos</th>
          <td colSpan={2}>Los mismos en los dos</td>
        </tr>
      </tbody>
    </table>
  );
}
