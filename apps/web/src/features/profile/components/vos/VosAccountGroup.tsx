"use client";

import { useQueryClient } from "@tanstack/react-query";
import { DisplayNameSchema } from "@ynara/shared-schemas";
import { useRouter } from "next/navigation";
import { type FormEvent, useState } from "react";
import { Button, ButtonLink } from "@/components/kit/Button";
import { ConfirmModal } from "@/components/kit/ConfirmModal";
import { Field } from "@/components/kit/Field";
import { useToast } from "@/components/kit/ToastStack";
import { ABOUT_PATH, useAboutPending } from "@/features/onboarding/aboutLater";
import { type UserOut, useRevokeOtherSessions, useUpdateMe } from "@/features/profile/api";
import { revokeOthersErrorMessage } from "@/features/profile/passwordErrors";
import { restorePush } from "@/features/push/usePush";
import { SessionChangedError } from "@/lib/api";
import { clearWebSession } from "@/lib/session";
import { useSessionChange } from "@/lib/sessionChange";
import { useUserStore } from "@/stores/user";
import { ChangePasswordSheet, CreatePasswordSheet } from "./PasswordSheet";
import { VosGroup, VosRow } from "./parts";

/** Con qué se entra a la cuenta, en una línea. */
export function signInText(me: Pick<UserOut, "has_password" | "has_google">): string {
  if (me.has_password && me.has_google) return "Entrás con tu contraseña o con Google.";
  return me.has_google ? "Entrás con Google." : "Entrás con tu contraseña.";
}

/**
 * «Cuenta y seguridad» de Vos: cómo te llamo, con qué mail y cómo se entra, la contraseña
 * (cambiarla o crearla, según la cuenta) y las sesiones, la de acá y las otras. Lo que
 * depende de cómo es la cuenta no se ofrece hasta que `me` llega.
 */
export function VosAccountGroup({ me }: { me: UserOut | undefined }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const toast = useToast();
  const displayName = useUserStore((s) => s.displayName);
  const setDisplayName = useUserStore((s) => s.setDisplayName);
  const aboutPending = useAboutPending();
  const updateMe = useUpdateMe();
  const session = useSessionChange();
  const revoke = useRevokeOtherSessions({
    saveTokens: session.saveTokens,
    getRefreshToken: () => useUserStore.getState().refreshToken,
  });
  // Qué hoja se abrió, y no lo que diga la cuenta: al crear la contraseña la cuenta pasa a
  // tener una, y la hoja no puede cambiar de contenido mientras se cierra.
  const [sheet, setSheet] = useState<"change" | "create" | null>(null);
  const [asking, setAsking] = useState<"logout" | "others" | null>(null);
  const passwordSheet = {
    email: me?.email ?? "",
    onClose: () => setSheet(null),
  };

  async function saveName(value: string) {
    try {
      const updated = await updateMe.mutateAsync({ display_name: value });
      setDisplayName(updated.display_name ?? "");
      toast("Nombre guardado.");
    } catch (error) {
      if (error instanceof SessionChangedError) return;
      toast("No pude guardar el nombre. Probá de nuevo.", { variant: "error" });
    }
  }

  function logout() {
    clearWebSession(queryClient);
    router.push("/onboarding");
  }

  /** Al cortar las sesiones, el backend borró las suscripciones de avisos de todos lados. */
  function afterCut(message: string) {
    toast(message);
    void restorePush().then((ok) => {
      if (ok) return;
      toast("No pude volver a prender los avisos acá. Pruebo de nuevo cuando vuelvas a abrirme.", {
        variant: "error",
      });
    });
  }

  async function closeOthers() {
    if (revoke.isPending) return;
    try {
      await session.run(() => revoke.mutateAsync());
      afterCut("Listo, cerré tu sesión en los otros dispositivos.");
    } catch (error) {
      if (error instanceof SessionChangedError) return;
      toast(revokeOthersErrorMessage(error), { variant: "error" });
    }
  }

  return (
    <>
      <VosGroup title="Cuenta y seguridad">
        <NameField
          current={(displayName ?? "").trim()}
          pending={updateMe.isPending}
          onSave={saveName}
        />
        {aboutPending ? (
          <VosRow
            title="Contame de vos"
            sub="A qué te dedicás y cómo venís, para conocerte antes."
            control={() => (
              <ButtonLink href={ABOUT_PATH} size="sm" aria-label="Contar de vos">
                Contar
              </ButtonLink>
            )}
          />
        ) : null}
        {me ? (
          <VosRow
            title="Mail y contraseña"
            sub={
              <>
                <span className="y-vos-mail">{me.email}</span>
                <br />
                {signInText(me)}
              </>
            }
            after={
              me.has_password || me.has_google ? (
                <button
                  type="button"
                  className="y-link-btn y-vos-test"
                  aria-haspopup="dialog"
                  // Las dos cosas cortan las sesiones y traen tokens nuevos: de a una.
                  aria-disabled={revoke.isPending || undefined}
                  onClick={() => {
                    if (!revoke.isPending) setSheet(me.has_password ? "change" : "create");
                  }}
                >
                  {me.has_password ? "Cambiar la contraseña" : "Crear una contraseña"}
                </button>
              ) : null
            }
          />
        ) : null}
        <VosRow
          title="Tu sesión"
          sub="Está abierta en este dispositivo."
          after={
            me ? (
              <button
                type="button"
                className="y-link-btn y-vos-test"
                aria-haspopup="dialog"
                aria-disabled={revoke.isPending || undefined}
                onClick={() => {
                  if (!revoke.isPending) setAsking("others");
                }}
              >
                {revoke.isPending ? "Cerrando las otras…" : "Cerrar las de otros dispositivos"}
              </button>
            ) : null
          }
          control={() => (
            <Button
              size="sm"
              aria-haspopup="dialog"
              // La respuesta trae los tokens con los que se sale: hasta tenerlos, no se puede.
              disabled={revoke.isPending}
              onClick={() => setAsking("logout")}
            >
              Cerrar sesión
            </Button>
          )}
        />
      </VosGroup>

      <ChangePasswordSheet
        {...passwordSheet}
        open={sheet === "change"}
        onDone={() => afterCut("Contraseña cambiada. Cerré tu sesión en los otros dispositivos.")}
      />
      <CreatePasswordSheet
        {...passwordSheet}
        open={sheet === "create"}
        onDone={() => afterCut("Listo, ya podés entrar con tu mail y tu contraseña.")}
      />
      <ConfirmModal
        open={asking === "others"}
        onClose={() => setAsking(null)}
        title="¿Cerrar las otras sesiones?"
        text="Acá seguís adentro. En los demás dispositivos vas a tener que entrar de nuevo, y hasta entonces no les llegan avisos."
        confirm="Cerrar las otras"
        onConfirm={() => void closeOthers()}
      />
      <ConfirmModal
        open={asking === "logout"}
        onClose={() => setAsking(null)}
        title="¿Cerrar sesión?"
        text="Vas a salir de tu cuenta. Para seguir, vas a tener que entrar de nuevo."
        confirm="Cerrar sesión"
        onConfirm={logout}
      />
    </>
  );
}

/** El nombre con el que te llama Ynara: se edita en el lugar y se guarda con un botón. */
function NameField({
  current,
  pending,
  onSave,
}: {
  current: string;
  pending: boolean;
  onSave: (value: string) => Promise<void>;
}) {
  const [value, setValue] = useState(current);
  const [error, setError] = useState<string | null>(null);

  function submit(event: FormEvent) {
    event.preventDefault();
    if (pending) return;
    const parsed = DisplayNameSchema.safeParse(value.trim());
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "Revisá el nombre.");
      return;
    }
    setError(null);
    void onSave(parsed.data);
  }

  return (
    <form className="y-row y-vos-stack" onSubmit={submit} noValidate>
      <Field label="Cómo te llamo" error={error} className="y-vos-name">
        {(control) => (
          <div className="y-vos-name-row">
            <input
              {...control}
              className="y-input"
              value={value}
              placeholder="Tu nombre"
              maxLength={40}
              autoComplete="given-name"
              readOnly={pending}
              onChange={(event) => {
                setValue(event.target.value);
                setError(null);
              }}
            />
            <Button
              type="submit"
              disabled={!pending && value.trim() === current}
              state={pending ? "loading" : "idle"}
              loadingText="Guardando…"
            >
              Guardar
            </Button>
          </div>
        )}
      </Field>
    </form>
  );
}
