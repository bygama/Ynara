"use client";

import { type BillingMe, useCheckout } from "@ynara/core/features/billing";
import { CheckoutInSchema } from "@ynara/shared-schemas";
import { type FormEvent, useEffect, useId, useState } from "react";
import { DragSheet } from "@/components/kit/DragSheet";
import { openCheckout } from "@/features/billing/checkout";
import {
  BILLING_OFF_TEXT,
  checkoutErrorText,
  formatPrice,
  isCheckoutUrl,
  premiumLeadText,
} from "@/features/billing/copy";

type Props = {
  open: boolean;
  onClose: () => void;
  me: BillingMe;
  /** El mail de la cuenta, para prellenar el de Mercado Pago. */
  accountEmail: string | undefined;
};

/**
 * El paywall del diseño nuevo (ADR-043): qué es Premium, cuánto sale y el pago con
 * Mercado Pago. Premium es solo más uso por día; las funciones son las mismas. Con el
 * cobro apagado no hay botón: dice que todavía no se puede pagar.
 */
export function PremiumSheet({ open, onClose, me, accountEmail }: Props) {
  const id = useId();
  const formId = `${id}-f`;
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
          <button
            type="submit"
            form={formId}
            className="y-btn y-btn-primary"
            aria-disabled={pending || undefined}
          >
            {pending ? "Abriendo Mercado Pago…" : "Ir a Mercado Pago"}
          </button>
        ) : undefined
      }
    >
      <div className="y-vos-pay-head">
        <p>{premiumLeadText(me.premium_usage)}</p>
        <p>
          <span className="y-tnum">{formatPrice(me.price_ars)}</span> por mes
          {me.billing_enabled ? ", con Mercado Pago. Te das de baja cuando quieras." : "."}
        </p>
      </div>
      {me.billing_enabled ? (
        <form id={formId} className="y-field" onSubmit={submit} noValidate>
          <label htmlFor={`${id}-m`}>Mail de Mercado Pago</label>
          <input
            id={`${id}-m`}
            className="y-input"
            type="email"
            inputMode="email"
            autoComplete="email"
            spellCheck={false}
            value={email}
            // Vacío, se usa el de la cuenta: se ve cuál.
            placeholder={accountEmail}
            maxLength={254}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? `${id}-h ${id}-e` : `${id}-h`}
            onChange={(event) => {
              setEmail(event.target.value);
              setError(null);
            }}
          />
          <p id={`${id}-h`} className="y-note">
            Tiene que ser el de la cuenta de Mercado Pago con la que vas a pagar.
          </p>
          {error ? (
            <p id={`${id}-e`} className="y-field-error" role="alert">
              {error}
            </p>
          ) : null}
        </form>
      ) : (
        <p>{BILLING_OFF_TEXT}</p>
      )}
    </DragSheet>
  );
}
