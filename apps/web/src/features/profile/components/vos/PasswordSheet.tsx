"use client";

import { PasswordChangeRequestSchema, PasswordSetRequestSchema } from "@ynara/shared-schemas";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/kit/Button";
import { DragSheet } from "@/components/kit/DragSheet";
import { focusFirstError } from "@/components/kit/Field";
import { PASSWORD_REQUIREMENTS, PasswordField } from "@/components/kit/PasswordField";
import { useChangePassword, usePasswordChallenge, useSetPassword } from "@/features/profile/api";
import {
  changePasswordError,
  type PasswordError,
  setPasswordError,
} from "@/features/profile/passwordErrors";
import { pushDevice } from "@/features/push/usePush";
import { useReducedMotion } from "@/hooks/useReducedMotion";
import { env } from "@/lib/env";
import { useUserStore } from "@/stores/user";
import { GoogleConfirm } from "../GoogleConfirm";

/** Guarda los tokens nuevos de esta sesión: los de antes dejan de valer. */
export const saveSessionTokens = (tokens: { access_token: string; refresh_token: string }) =>
  useUserStore
    .getState()
    .setTokens({ token: tokens.access_token, refreshToken: tokens.refresh_token });

type Props = {
  open: boolean;
  onClose: () => void;
  /** El mail de la cuenta: con él, el gestor de contraseñas sabe cuál actualizar. */
  email: string;
  /** Quedó guardada: la hoja ya se cierra. */
  onDone: () => void;
};

/**
 * El usuario, para el gestor de contraseñas: tiene que estar en el formulario y no ser
 * `type="hidden"`. No se ve ni se alcanza con Tab.
 */
function Username({ email }: { email: string }) {
  return (
    <input
      type="email"
      name="username"
      autoComplete="username"
      value={email}
      readOnly
      tabIndex={-1}
      aria-hidden
      className="sr-only"
    />
  );
}

/**
 * Cambiar la contraseña: la actual y la nueva. Con el pedido en curso la hoja no se cierra
 * por ninguna vía, así el resultado siempre cae a la vista. Al cerrar no quedan contraseñas
 * ni en el estado ni en la mutation.
 */
export function ChangePasswordSheet({ open, onClose, email, onDone }: Props) {
  const formId = useId();
  const form = useRef<HTMLFormElement>(null);
  const reduced = useReducedMotion();
  const change = useChangePassword({ saveTokens: saveSessionTokens });
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [error, setError] = useState<PasswordError | null>(null);
  // Guard del doble envío y del cierre: `isPending` recién cambia en el próximo render.
  const inFlight = useRef(false);

  function close() {
    if (inFlight.current) return;
    setCurrent("");
    setNext("");
    setError(null);
    change.reset();
    onClose();
  }

  function fail(problem: PasswordError) {
    setError(problem);
    if (problem.field !== "form") focusFirstError(form.current, { reduced });
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (inFlight.current) return;
    const parsed = PasswordChangeRequestSchema.safeParse({
      currentPassword: current,
      newPassword: next,
    });
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      fail({
        field: issue?.path[0] === "currentPassword" ? "current" : "next",
        message: issue ? `${issue.message}.` : "Revisá la contraseña.",
      });
      return;
    }
    inFlight.current = true;
    setError(null);
    try {
      await change.mutateAsync(parsed.data);
      // El backend borró las suscripciones de avisos de todos los dispositivos.
      void pushDevice.sync();
      inFlight.current = false;
      close();
      onDone();
    } catch (failure) {
      change.reset();
      fail(changePasswordError(failure));
    } finally {
      inFlight.current = false;
    }
  }

  return (
    <DragSheet
      open={open}
      onClose={close}
      title="Cambiar la contraseña"
      eyebrow="Se cierra tu sesión en los otros dispositivos."
      footer={
        <>
          <Button disabled={change.isPending} onClick={close}>
            Cancelar
          </Button>
          <Button
            type="submit"
            form={formId}
            variant="primary"
            state={change.isPending ? "loading" : "idle"}
            loadingText="Guardando…"
          >
            Guardar
          </Button>
        </>
      }
    >
      <form ref={form} id={formId} className="y-vos-form" onSubmit={submit} noValidate>
        <Username email={email} />
        <PasswordField
          label="Contraseña actual"
          name="current-password"
          autoComplete="current-password"
          value={current}
          readOnly={change.isPending}
          error={error?.field === "current" ? error.message : null}
          onChange={(event) => {
            setCurrent(event.target.value);
            setError(null);
          }}
        />
        <PasswordField
          label="Contraseña nueva"
          name="new-password"
          autoComplete="new-password"
          requirements={PASSWORD_REQUIREMENTS}
          value={next}
          readOnly={change.isPending}
          error={error?.field === "next" ? error.message : null}
          onChange={(event) => {
            setNext(event.target.value);
            setError(null);
          }}
        />
        {error?.field === "form" ? (
          <p role="alert" className="y-field-error">
            {error.message}
          </p>
        ) : null}
      </form>
    </DragSheet>
  );
}

/**
 * Crear la contraseña de una cuenta que entra con Google. Primero la contraseña, ya
 * revisada; después el botón de Google, que es la confirmación: su credencial sirve una sola
 * vez y no se puede gastar en una contraseña que no va a pasar.
 */
export function CreatePasswordSheet({ open, onClose, email, onDone }: Props) {
  const form = useRef<HTMLFormElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const confirmStep = useRef<HTMLElement>(null);
  const reduced = useReducedMotion();
  const create = useSetPassword({ saveTokens: saveSessionTokens });
  const [next, setNext] = useState("");
  const [step, setStep] = useState<"write" | "confirm">("write");
  const [error, setError] = useState<PasswordError | null>(null);
  const inFlight = useRef(false);

  useEffect(() => {
    if (step === "confirm") confirmStep.current?.focus();
  }, [step]);

  function close() {
    if (inFlight.current) return;
    setNext("");
    setStep("write");
    setError(null);
    create.reset();
    onClose();
  }

  function fail(problem: PasswordError) {
    setError(problem);
    if (problem.field === "form") return;
    setStep("write");
    focusFirstError(form.current, { reduced });
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (step === "confirm") return;
    const parsed = PasswordSetRequestSchema.shape.newPassword.safeParse(next);
    if (!parsed.success) {
      fail({
        field: "next",
        message: `${parsed.error.issues[0]?.message ?? "Revisá la contraseña"}.`,
      });
      return;
    }
    setError(null);
    setStep("confirm");
  }

  async function confirm(googleCredential: string): Promise<boolean> {
    if (inFlight.current) return false;
    inFlight.current = true;
    setError(null);
    try {
      await create.mutateAsync({ googleCredential, newPassword: next });
      void pushDevice.sync();
      inFlight.current = false;
      close();
      onDone();
      return true;
    } catch (failure) {
      create.reset();
      fail(setPasswordError(failure));
      return false;
    } finally {
      inFlight.current = false;
    }
  }

  return (
    <DragSheet
      open={open}
      onClose={close}
      title="Crear una contraseña"
      eyebrow="Vas a poder entrar con tu mail, además de con Google."
    >
      <form ref={form} className="y-vos-form" onSubmit={submit} noValidate>
        <Username email={email} />
        <PasswordField
          ref={field}
          label="Contraseña nueva"
          name="new-password"
          autoComplete="new-password"
          requirements={PASSWORD_REQUIREMENTS}
          value={next}
          readOnly={step === "confirm"}
          error={error?.field === "next" ? error.message : null}
          onChange={(event) => {
            setNext(event.target.value);
            setError(null);
          }}
        />
        {step === "write" ? (
          <div className="y-vos-acts">
            <Button type="submit" variant="primary">
              Seguir
            </Button>
            <Button onClick={close}>Cancelar</Button>
          </div>
        ) : null}
      </form>
      {step === "confirm" ? (
        // «Seguir» se fue: el foco pasa a lo que sigue.
        <section
          ref={confirmStep}
          tabIndex={-1}
          aria-label="Confirmar con Google"
          className="y-vos-form outline-none"
        >
          <ConfirmWithGoogle
            pending={create.isPending}
            error={error?.field === "form" ? error.message : null}
            onConfirm={confirm}
            onCancel={close}
          />
          <button
            type="button"
            className="y-link-btn y-vos-test"
            disabled={create.isPending}
            onClick={() => {
              setError(null);
              setStep("write");
              field.current?.focus();
            }}
          >
            Escribir otra contraseña
          </button>
        </section>
      ) : null}
    </DragSheet>
  );
}

function ConfirmWithGoogle(props: {
  pending: boolean;
  error: string | null;
  onConfirm: (credential: string) => Promise<boolean>;
  onCancel: () => void;
}) {
  const challenge = usePasswordChallenge({ enabled: Boolean(env.NEXT_PUBLIC_GOOGLE_CLIENT_ID) });
  return (
    <GoogleConfirm
      {...props}
      challenge={challenge}
      prompt="Falta confirmar que sos vos: elegí la cuenta de Google con la que entrás y la contraseña queda guardada."
      pendingText="Guardando…"
    />
  );
}
