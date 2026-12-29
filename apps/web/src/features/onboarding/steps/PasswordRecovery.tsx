"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation } from "@tanstack/react-query";
import {
  PASSWORD_RESET_RESEND_COOLDOWN_MS,
  PASSWORD_RESET_RESENT_COPY,
  PASSWORD_RESET_SENT_COPY,
  passwordForgotErrorMessage,
  passwordForgotRetryDelayMs,
  passwordResetError,
  requestPasswordReset,
  resetPassword,
} from "@ynara/core/features/auth";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { type SubmitHandler, useForm } from "react-hook-form";
import type { z } from "zod";
import { Button } from "@/components/ui/Button";
// Importar desde `@/lib/api` corre el side-effect que configura el cliente HTTP de core.
import "@/lib/api";
import { PASSWORD_REQUIREMENTS } from "@/components/kit/PasswordField";
import { StepField } from "../components/StepField";
import { StepFooter } from "../components/StepFooter";
import { StepShell } from "../components/StepShell";
import { PasswordForgotRequestSchema, PasswordResetRequestSchema } from "../schemas";

type ForgotValues = z.infer<typeof PasswordForgotRequestSchema>;
type ResetValues = z.infer<typeof PasswordResetRequestSchema>;

/**
 * Dónde va la recuperación. Vive en `AuthStep` para que «Volver» no la pierda: quien vuelve
 * al login y entra otra vez sigue en la pantalla del código, sin pedir uno nuevo (cada pedido
 * reemplaza al anterior y hay pocos por hora).
 */
export type RecoveryState = {
  email: string;
  stage: "request" | "code";
  /** Cuándo se pidió el último código (`Date.now()`), para la espera del reenvío. */
  sentAt: number | null;
};

export const INITIAL_RECOVERY: RecoveryState = { email: "", stage: "request", sentAt: null };

type Props = {
  state: RecoveryState;
  onChange: (state: RecoveryState) => void;
  /** La contraseña cambió: se vuelve al login con este mail cargado. */
  onDone: (email: string) => void;
  /** Vuelve al login con el mail que está escrito. */
  onCancel: (email: string) => void;
};

/**
 * Recuperar la contraseña por mail (ADR-034 D6): primero el mail, después el código que llegó
 * y la contraseña nueva. Haya o no una cuenta, el aviso es el mismo.
 */
export function PasswordRecovery({ state, onChange, onDone, onCancel }: Props) {
  return state.stage === "request" ? (
    <ForgotForm
      initialEmail={state.email}
      onSent={(email) => onChange({ email, stage: "code", sentAt: Date.now() })}
      // La espera del reenvío es del pedido de ese mail: con otro, arranca sin espera.
      onHaveCode={(email) =>
        onChange({
          email,
          stage: "code",
          sentAt: sameEmail(email, state.email) ? state.sentAt : null,
        })
      }
      onCancel={onCancel}
    />
  ) : (
    <ResetForm
      email={state.email}
      sentAt={state.sentAt}
      onResent={() => onChange({ ...state, sentAt: Date.now() })}
      onDone={() => onDone(state.email)}
      onChangeEmail={() => onChange({ ...state, stage: "request" })}
      onCancel={() => onCancel(state.email)}
    />
  );
}

function ForgotForm({
  initialEmail,
  onSent,
  onHaveCode,
  onCancel,
}: {
  initialEmail: string;
  onSent: (email: string) => void;
  onHaveCode: (email: string) => void;
  onCancel: (email: string) => void;
}) {
  const form = useForm<ForgotValues>({
    resolver: zodResolver(PasswordForgotRequestSchema),
    defaultValues: { email: initialEmail },
    mode: "onSubmit",
  });

  const mutation = useMutation({
    mutationFn: (values: ForgotValues) => requestPasswordReset(values.email),
    retry: false,
    gcTime: 0,
    onSuccess: (_data, values) => onSent(values.email),
    // Después de un 429 (o un 503) se espera antes de otro pedido, que sumaría en el tope.
    onError: (error) => setBlockedUntil(Date.now() + passwordForgotRetryDelayMs(error)),
  });
  const [blockedUntil, setBlockedUntil] = useState<number | null>(null);
  const blockedIn = useSecondsLeft(blockedUntil);

  // Candado contra el doble envío: el botón se deshabilita recién con el render de `isPending`,
  // y cada pedido reemplaza el código anterior y gasta uno de los pocos por hora.
  const inFlight = useRef(false);
  const onSubmit: SubmitHandler<ForgotValues> = (values) => {
    if (inFlight.current || blockedIn > 0) return;
    inFlight.current = true;
    mutation.mutate(values, {
      onSettled: () => {
        inFlight.current = false;
      },
    });
  };

  const customNext = useMemo(
    () => (
      <Button
        type="submit"
        fullWidth
        disabled={mutation.isPending}
        aria-disabled={blockedIn > 0}
        form="forgot-form"
        className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50 sm:w-auto sm:min-w-[220px]"
      >
        {mutation.isPending
          ? "Enviando…"
          : blockedIn > 0
            ? `Mandarme un código en ${formatWait(blockedIn)}`
            : "Mandarme un código"}
      </Button>
    ),
    [mutation.isPending, blockedIn],
  );

  return (
    <StepShell
      hero
      title="Recuperá tu contraseña"
      subtitle="Escribí el mail de tu cuenta y te mandamos un código para elegir una contraseña nueva."
      footer={
        <StepFooter
          onBack={() => onCancel(form.getValues("email"))}
          backLabel="Volver"
          customNext={customNext}
        />
      }
      after={
        <div className="flex items-baseline gap-2 text-body-sm text-[var(--color-ink-soft)]">
          <span>¿Ya te llegó un código?</span>
          <Button
            variant="subtle"
            // Valida el mail sin pedir un código nuevo, que invalidaría el que ya llegó.
            onClick={form.handleSubmit((values) => onHaveCode(values.email))}
            className="text-body-sm"
          >
            Ya tengo un código
          </Button>
        </div>
      }
    >
      <form
        id="forgot-form"
        onSubmit={form.handleSubmit(onSubmit)}
        noValidate
        className="flex flex-col gap-5"
      >
        <StepField
          label="Email"
          type="email"
          autoComplete="username"
          autoFocus
          placeholder="vos@ejemplo.com"
          error={form.formState.errors.email?.message}
          {...form.register("email")}
        />
      </form>
      {mutation.isError ? (
        <p role="alert" className="text-body-sm text-[var(--color-error)]">
          {passwordForgotErrorMessage(mutation.error)}
        </p>
      ) : null}
    </StepShell>
  );
}

function ResetForm({
  email,
  sentAt,
  onResent,
  onDone,
  onChangeEmail,
  onCancel,
}: {
  email: string;
  sentAt: number | null;
  onResent: () => void;
  onDone: () => void;
  onChangeEmail: () => void;
  onCancel: () => void;
}) {
  const subtitleId = useId();
  const form = useForm<ResetValues>({
    resolver: zodResolver(PasswordResetRequestSchema),
    defaultValues: { email, code: "", newPassword: "" },
    mode: "onSubmit",
  });
  const [formError, setFormError] = useState<string | null>(null);
  // Hasta cuándo no se puede pedir otro después de un pedido que falló (429 o 503).
  const [blockedUntil, setBlockedUntil] = useState<number | null>(null);
  const resendIn = useSecondsLeft(
    Math.max(sentAt === null ? 0 : sentAt + PASSWORD_RESET_RESEND_COOLDOWN_MS, blockedUntil ?? 0) ||
      null,
  );
  const inFlight = useRef(false);

  const mutation = useMutation({
    mutationFn: (values: ResetValues) => resetPassword(values),
    // Un reintento gastaría otro intento del código: cada intento sale de un clic.
    retry: false,
    // Las `variables` llevan la contraseña nueva: que no queden en el MutationCache.
    gcTime: 0,
    onSuccess: onDone,
    onError: (error) => {
      const { field, message } = passwordResetError(error);
      if (field === "form") {
        setFormError(message);
        return;
      }
      form.setError(field, { message });
    },
  });

  const resend = useMutation({
    mutationFn: () => requestPasswordReset(email),
    retry: false,
    gcTime: 0,
    onSuccess: () => {
      onResent();
      setBlockedUntil(null);
      // El código escrito ya no sirve: se limpia con su error.
      form.resetField("code");
      setFormError(null);
    },
    // El código anterior sigue valiendo: se deja escrito y se espera antes de otro intento.
    onError: (error) => setBlockedUntil(Date.now() + passwordForgotRetryDelayMs(error)),
  });
  const resendWaiting = resend.isPending || resendIn > 0;

  // Mismo candado que el pedido: un doble envío gastaría otro intento del código.
  const onSubmit: SubmitHandler<ResetValues> = (values) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setFormError(null);
    mutation.mutate(values, {
      onSettled: () => {
        inFlight.current = false;
      },
    });
  };

  const customNext = useMemo(
    () => (
      <Button
        type="submit"
        fullWidth
        disabled={mutation.isPending}
        form="reset-form"
        className="sm:w-auto sm:min-w-[220px]"
      >
        {mutation.isPending ? "Cambiando…" : "Cambiar contraseña"}
      </Button>
    ),
    [mutation.isPending],
  );

  return (
    <StepShell
      hero
      title="Revisá tu mail"
      subtitle={PASSWORD_RESET_SENT_COPY}
      subtitleId={subtitleId}
      footer={<StepFooter onBack={onCancel} backLabel="Volver" customNext={customNext} />}
      after={
        <div className="flex flex-col gap-2">
          <div className="flex items-baseline gap-2 text-body-sm text-[var(--color-ink-soft)]">
            <span>¿No te llegó?</span>
            {/* `aria-disabled` y no `disabled`: así el foco no se cae al `body` mientras espera. */}
            <Button
              variant="subtle"
              onClick={() => {
                if (!resendWaiting) resend.mutate();
              }}
              aria-disabled={resendWaiting}
              className="text-body-sm aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
            >
              {resendIn > 0
                ? `Mandar otro código en ${formatWait(resendIn)}`
                : "Mandar otro código"}
            </Button>
          </div>
          {/* Región viva montada desde el principio: los lectores anuncian el cambio. */}
          <p role="status" className="text-body-sm text-[var(--color-ink-soft)]">
            {resend.isSuccess ? PASSWORD_RESET_RESENT_COPY : ""}
            {resend.isError ? passwordForgotErrorMessage(resend.error) : ""}
          </p>
        </div>
      }
    >
      <p className="text-body-sm text-[var(--color-ink-soft)]">
        Código para <span className="text-[var(--color-ink)]">{email}</span>.{" "}
        <Button variant="subtle" onClick={onChangeEmail} className="text-body-sm">
          Usar otro mail
        </Button>
      </p>
      <form
        id="reset-form"
        onSubmit={form.handleSubmit(onSubmit)}
        noValidate
        className="flex flex-col gap-5"
      >
        {/* El mail queda en el form, fuera de vista, para que el navegador guarde la contraseña nueva con él. */}
        <input
          type="email"
          autoComplete="username"
          readOnly
          tabIndex={-1}
          aria-hidden
          className="sr-only"
          {...form.register("email")}
        />
        <StepField
          label="Código"
          autoComplete="one-time-code"
          autoCapitalize="characters"
          autoCorrect="off"
          spellCheck={false}
          autoFocus
          // El foco cae acá y no en el título: el aviso del subtítulo se lee con el campo.
          aria-describedby={subtitleId}
          placeholder="ABCD-2345"
          hint="Vale 30 minutos."
          error={form.formState.errors.code?.message}
          {...form.register("code")}
        />
        <StepField
          label="Contraseña nueva"
          type="password"
          autoComplete="new-password"
          placeholder="Mínimo 10, con letras y números"
          requirements={PASSWORD_REQUIREMENTS}
          error={form.formState.errors.newPassword?.message}
          {...form.register("newPassword")}
        />
      </form>
      {formError ? (
        <p role="alert" className="text-body-sm text-[var(--color-error)]">
          {formError}
        </p>
      ) : null}
    </StepShell>
  );
}

/** Segundos que faltan hasta `until` (0 si ya pasó o no hay), con un tic por segundo. */
/** La espera en segundos hasta 90; más larga (un `Retry-After` de un 429), en minutos. */
function formatWait(seconds: number): string {
  return seconds > 90 ? `${Math.ceil(seconds / 60)} min` : `${seconds} s`;
}

/** Mismo mail aunque cambien las mayúsculas o queden espacios del autocompletado. */
export function sameEmail(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

function useSecondsLeft(until: number | null): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (until === null) return;
    setNow(Date.now());
    const id = window.setInterval(() => {
      const current = Date.now();
      setNow(current);
      if (current >= until) window.clearInterval(id);
    }, 1000);
    return () => window.clearInterval(id);
  }, [until]);
  if (until === null) return 0;
  // `now` puede venir del tic anterior cuando cambia `until`: nunca contar más de lo que falta.
  return Math.max(0, Math.ceil((until - Math.max(now, Date.now())) / 1000));
}
