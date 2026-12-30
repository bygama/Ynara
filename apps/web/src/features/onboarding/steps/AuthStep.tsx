"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { type QueryClient, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  type AuthSession,
  GOOGLE_ACCOUNT_LINKED_COPY,
  type GoogleLoginResult,
  googleSignInErrorMessage,
  inviteErrorMessage,
  type LoginResult,
  logIn,
  logInWithGoogle,
  PASSWORD_RESET_DONE_COPY,
  SIGNUP_LOGIN_FAILED_COPY,
  SignupLoginError,
  signUp,
} from "@ynara/core/features/auth";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { type SubmitHandler, useForm } from "react-hook-form";
import type { z } from "zod";
import { GoogleSignInButton } from "@/components/GoogleSignInButton";
import { PASSWORD_REQUIREMENTS } from "@/components/kit/PasswordField";
import { Button } from "@/components/ui/Button";
import { rememberGoogleLoginHint } from "@/features/integrations/useGoogleCalendarConnect";
// Importar desde `@/lib/api` corre el side-effect que configura el cliente HTTP
// de core (base URL + token provider) antes de la primera llamada signUp/logIn.
import { ApiError } from "@/lib/api";
import { entryPath } from "@/lib/entryPath";
import { env } from "@/lib/env";
import { FEATURES } from "@/lib/features";
import { hasKnownAccount, markKnownAccount } from "@/lib/knownAccount";
import { qk } from "@/lib/queryKeys";
import { hasSessionEnded, noteSessionEnded } from "@/lib/sessionEnded";
import { StepField } from "../components/StepField";
import { StepFooter } from "../components/StepFooter";
import { StepShell } from "../components/StepShell";
import { AUTH_PRIVACY_COPY, AUTH_STEP_COPY, SESSION_ENDED_COPY } from "../constants";
import { useOnboardingNav } from "../hooks/useOnboardingNav";
import { recoverProfileFromLogin } from "../recoverProfileFromLogin";
import {
  type ApiErrorBody,
  LoginRequestSchema,
  SignupFormSchema,
  type SignupFormValues,
} from "../schemas";
import { useOnboardingStore } from "../store";
import {
  INITIAL_RECOVERY,
  PasswordRecovery,
  type RecoveryState,
  sameEmail,
} from "./PasswordRecovery";

type AuthMode = "signup" | "login";

/** Aviso arriba del login: la cuenta se creó pero no entró, o se cambió la contraseña. */
type LoginNotice = "created" | "reset";
type LoginStart = { email: string; notice: LoginNotice | null };

/** Lo que viaja en el alta: la contraseña repetida se queda en el form. */
type SignupCredentials = Pick<SignupFormValues, "email" | "password" | "inviteCode">;
type LoginValues = z.infer<typeof LoginRequestSchema>;

const noopSubscribe = () => () => {};
const getServerStartMode = () => null;

/**
 * Con qué formulario arranca el paso: «Iniciar sesión» si en este navegador ya se usó
 * una cuenta, «Crear cuenta» si no. `null` mientras no se sabe (en el servidor y al
 * hidratar, que no tienen navegador que consultar).
 *
 * Se lee una sola vez por montaje: crear la cuenta o iniciar sesión marcan el navegador,
 * y eso no tiene que cambiarle el formulario a quien ya lo está mirando.
 */
function useStartMode(): AuthMode | null {
  const read = useRef<AuthMode | null>(null);
  const getSnapshot = () => {
    if (read.current === null) read.current = hasKnownAccount() ? "login" : "signup";
    return read.current;
  };
  return useSyncExternalStore(noopSubscribe, getSnapshot, getServerStartMode);
}

export function AuthStep() {
  const startMode = useStartMode();
  // Lo que la persona eligió con los enlaces de abajo. `null` = todavía no tocó nada y
  // vale el formulario de arranque.
  const [chosenMode, setMode] = useState<AuthMode | "recover" | null>(null);
  // Email con el que arranca el login: el de una cuenta que se creó pero no pudo loguearse
  // (`SignupLoginError`), el de una contraseña recién cambiada o el que estaba escrito al
  // ir a recuperarla. Solo el email: la contraseña no pasa de un form a otro.
  const [loginEmail, setLoginEmail] = useState<LoginStart | null>(null);
  // La recuperación de la contraseña: sobrevive a «Volver» para no tener que pedir otro código.
  const [recovery, setRecovery] = useState<RecoveryState>(INITIAL_RECOVERY);
  // Sesión de una cuenta que el ingreso con Google unió (`account_linked`): mientras dure se
  // muestra solo el aviso, sin el form con contraseña, que ya no sirve para esa cuenta.
  const [linked, setLinked] = useState<GoogleLoginResult | null>(null);
  if (linked) return <AccountLinkedNotice session={linked} />;
  if (DEV_LOGIN) return <DevAutoLogin credentials={DEV_LOGIN} />;
  // Sin saber cuál toca no se dibuja ninguno: así quien vuelve no ve «Crear cuenta» un
  // instante antes de «Iniciar sesión».
  if (startMode === null) return null;
  const mode = chosenMode ?? startMode;
  if (mode === "recover") {
    return (
      <PasswordRecovery
        state={recovery}
        onChange={setRecovery}
        onDone={(email) => {
          setRecovery(INITIAL_RECOVERY);
          setLoginEmail({ email, notice: "reset" });
          setMode("login");
        }}
        onCancel={(email) => {
          setLoginEmail({ email, notice: null });
          setMode("login");
        }}
      />
    );
  }
  return mode === "signup" ? (
    <SignupForm
      onLinked={setLinked}
      onSwitch={() => setMode("login")}
      onAccountCreated={(email) => {
        setLoginEmail({ email, notice: "created" });
        setMode("login");
      }}
    />
  ) : (
    <LoginForm
      onLinked={setLinked}
      start={loginEmail}
      onForgot={(email) => {
        // Con un código ya pedido para este mail (o sin mail escrito) se vuelve a su pantalla;
        // si no, el pedido arranca con el mail escrito.
        setRecovery((current) =>
          current.stage === "code" && (email.trim() === "" || sameEmail(email, current.email))
            ? current
            : { email, stage: "request", sentAt: null },
        );
        setMode("recover");
      }}
      onSwitch={() => {
        setLoginEmail(null);
        setMode("signup");
      }}
    />
  );
}

// ============================================================
// Entrada automática (solo desarrollo)
// ============================================================

/**
 * Cuenta con la que la web entra sola en desarrollo, contra el backend real:
 * `NEXT_PUBLIC_DEV_LOGIN_EMAIL` y `NEXT_PUBLIC_DEV_LOGIN_PASSWORD` en
 * `.env.local`. Nunca en producción: ahí vale `null` aunque estén cargadas.
 */
const DEV_LOGIN: { email: string; password: string } | null =
  process.env.NODE_ENV !== "production" &&
  process.env.NEXT_PUBLIC_DEV_LOGIN_EMAIL &&
  process.env.NEXT_PUBLIC_DEV_LOGIN_PASSWORD
    ? {
        email: process.env.NEXT_PUBLIC_DEV_LOGIN_EMAIL,
        password: process.env.NEXT_PUBLIC_DEV_LOGIN_PASSWORD,
      }
    : null;

/** Inicia sesión sola con la cuenta de desarrollo; si falla, muestra el login de siempre. */
function DevAutoLogin({ credentials }: { credentials: { email: string; password: string } }) {
  const completeLogin = useCompleteLogin();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    logIn(credentials).then(
      (session) => {
        if (active) completeLogin(session);
      },
      () => {
        if (active) setFailed(true);
      },
    );
    return () => {
      active = false;
    };
  }, [credentials, completeLogin]);
  if (failed)
    return <LoginForm onSwitch={() => {}} onForgot={() => {}} start={null} onLinked={() => {}} />;
  return (
    <StepShell hero title="Entrando…">
      {null}
    </StepShell>
  );
}

// ============================================================
// Signup
// ============================================================

function SignupForm({
  onSwitch,
  onAccountCreated,
  onLinked,
}: {
  onSwitch: () => void;
  onAccountCreated: (email: string) => void;
  onLinked: (session: GoogleLoginResult) => void;
}) {
  const { next } = useOnboardingNav("auth");
  const queryClient = useQueryClient();
  const setAuth = useOnboardingStore((s) => s.setAuth);
  // El registro va sin código de invitación: el alta no lo ofrece. El campo solo se abre
  // si el backend lo exige (`AUTH_INVITE_REQUIRED` prendido), para no dejar a nadie trabado.
  const [showInvite, setShowInvite] = useState(false);

  const form = useForm<SignupFormValues>({
    resolver: zodResolver(SignupFormSchema),
    defaultValues: { email: "", password: "", passwordConfirm: "", inviteCode: "" },
    mode: "onSubmit",
  });

  // 2-step real contra el backend: signUp = register THEN token (core).
  // register devuelve el UserOut (sin token); token() devuelve access_token.
  // El refresh_token que devuelve token() se propaga al draft y luego al user
  // store para renovar el access token ante un 401.
  // La invalidación de cache vive en onSuccess vía `invalidateUserScopedQueries`
  // (helper); react-doctor no la ve a través del wrapper → falso positivo.
  // react-doctor-disable-next-line react-doctor/query-mutation-missing-invalidation
  const mutation = useMutation({
    mutationFn: (credentials: SignupCredentials): Promise<AuthSession> => signUp(credentials),
    // Las `variables` llevan la contraseña: que no queden en el MutationCache.
    gcTime: 0,
    onSuccess: (session) => {
      markKnownAccount();
      noteSessionEnded(false);
      setAuth({
        userId: session.userId,
        token: session.token,
        refreshToken: session.refreshToken,
        mode: "signup",
      });
      // No hay query "me" en core (el perfil vive en el store), pero esto cruza
      // el borde de identidad: limpiamos los caches por usuario para que las
      // vistas posteriores no muestren datos de un estado previo.
      invalidateUserScopedQueries(queryClient);
      next();
    },
    onError: (error, credentials) => {
      // La cuenta ya existe (el login de después falló): reintentar el alta daría 409,
      // así que se pasa al login con el email ya cargado.
      if (error instanceof SignupLoginError) {
        markKnownAccount();
        onAccountCreated(credentials.email);
        return;
      }
      // Rechazo por invitación (403): el aviso va al campo del código, que se abre si
      // estaba cerrado.
      const inviteMessage = inviteErrorMessage(error);
      if (inviteMessage) {
        setShowInvite(true);
        form.setError("inviteCode", { message: inviteMessage });
        return;
      }
      bindServerError(error, form.setError);
    },
  });

  // El campo recién abierto todavía no estaba montado cuando llegó el error: el foco se
  // lleva cuando aparece el aviso.
  const inviteError = form.formState.errors.inviteCode?.message;
  useEffect(() => {
    if (inviteError) form.setFocus("inviteCode");
  }, [inviteError, form]);

  // La contraseña repetida ya se comparó en el form: al backend van el mail, la
  // contraseña y, si se escribió, el código de invitación.
  const onSubmit: SubmitHandler<SignupFormValues> = ({ email, password, inviteCode }) => {
    mutation.mutate(inviteCode ? { email, password, inviteCode } : { email, password });
  };

  // Memoizado: StepFooter es un hijo que recibe JSX por prop; sin memo recibiría
  // un nodo nuevo en cada render y se redibujaría aunque nada relevante cambie.
  const customNext = useMemo(
    () => (
      <Button
        type="submit"
        fullWidth
        disabled={mutation.isPending}
        form="signup-form"
        className="sm:w-auto sm:min-w-[220px]"
      >
        {mutation.isPending ? "Creando…" : "Crear cuenta"}
      </Button>
    ),
    [mutation.isPending],
  );

  return (
    <StepShell
      hero
      title={AUTH_STEP_COPY.signup.title}
      // Diseño nuevo: antes del primer campo, solo el titular de la guía y el título (el
      // titular ya presenta a Ynara); el aviso de privacidad baja con la alternativa,
      // debajo de la acción. En el de siempre, la bajada y el aviso van en el encabezado.
      subtitle={FEATURES.newDesign ? undefined : AUTH_STEP_COPY.signup.subtitle}
      note={FEATURES.newDesign ? undefined : <PrivacyNote />}
      footer={<StepFooter customNext={customNext} />}
      after={
        <>
          <GoogleSignIn mode="signup" onLinked={onLinked} />
          {FEATURES.newDesign ? <PrivacyNote /> : null}
          {/* Cambio signup ↔ login, alineado a la izquierda (mismo eje que el form). En el
              diseño nuevo el aire lo pone la grilla de `.y-onb-after`. */}
          <div className={FEATURES.newDesign ? undefined : "flex flex-col items-start gap-1 pt-2"}>
            <AuthModeSwitchLink mode="signup" onChange={onSwitch} />
          </div>
        </>
      }
    >
      <form
        id="signup-form"
        onSubmit={form.handleSubmit(onSubmit)}
        noValidate
        className="flex flex-col gap-5"
      >
        <StepField
          label="Email"
          type="email"
          autoComplete="email"
          autoFocus
          placeholder="vos@ejemplo.com"
          error={form.formState.errors.email?.message}
          {...form.register("email")}
        />
        <StepField
          label="Contraseña"
          type="password"
          autoComplete="new-password"
          placeholder="Mínimo 10, con letras y números"
          requirements={PASSWORD_REQUIREMENTS}
          error={form.formState.errors.password?.message}
          // Con el aviso de «no coinciden» a la vista, corregir esta también revisa la repetida.
          {...form.register("password", { deps: ["passwordConfirm"] })}
        />
        <StepField
          label="Repetir contraseña"
          type="password"
          autoComplete="new-password"
          placeholder="Escribila otra vez"
          error={form.formState.errors.passwordConfirm?.message}
          {...form.register("passwordConfirm")}
        />
        {showInvite ? (
          <StepField
            label="Código de invitación"
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            placeholder="El que te pasaron"
            error={inviteError}
            {...form.register("inviteCode")}
          />
        ) : null}
      </form>
    </StepShell>
  );
}

/**
 * Aviso de privacidad del alta. Arranca en corto y «Ver más» abre el texto completo en el
 * mismo lugar, sin salir de la pantalla ni mover el formulario de más.
 *
 * El texto cambia antes del botón, así que va con `aria-live`: quien usa lector de
 * pantalla escucha el texto completo al abrirlo, sin tener que volver para atrás.
 */
function PrivacyNote() {
  const [open, setOpen] = useState(false);
  const textId = useId();

  return (
    <p className="text-body-sm text-pretty text-[var(--color-ink-soft)]">
      <span id={textId} aria-live="polite">
        {open ? AUTH_PRIVACY_COPY.full : AUTH_PRIVACY_COPY.short}
      </span>
      {/* Espacio duro: el botón baja de renglón junto con la última palabra, nunca solo. */}
      {"\u00A0"}
      <Button
        variant="subtle"
        aria-expanded={open}
        aria-controls={textId}
        onClick={() => setOpen((value) => !value)}
        // Sin relleno vertical para no estirar su renglón: a la vista mide lo que la
        // letra y el toque llega a 44 px con el pseudo-elemento (como en el chat).
        className="relative touch-manipulation py-0 text-body-sm before:absolute before:inset-x-0 before:-inset-y-3 before:content-['']"
      >
        {open ? "Ver menos" : "Ver más"}
      </Button>
      {/* Fuera del `aria-live` y en otra pestaña: abrirla no pierde lo cargado en el alta. */}
      {open ? (
        <>
          {" "}
          <Link
            href="/privacidad"
            target="_blank"
            rel="noopener noreferrer"
            className="underline underline-offset-4"
          >
            Política de privacidad
          </Link>
        </>
      ) : null}
    </p>
  );
}

// ============================================================
// Login
// ============================================================

function LoginForm({
  onSwitch,
  onForgot,
  start,
  onLinked,
}: {
  onSwitch: () => void;
  onForgot: (email: string) => void;
  start: LoginStart | null;
  onLinked: (session: GoogleLoginResult) => void;
}) {
  const completeLogin = useCompleteLogin();
  const [sessionEnded] = useState(() => FEATURES.newDesign && hasSessionEnded());

  const form = useForm<LoginValues>({
    resolver: zodResolver(LoginRequestSchema),
    defaultValues: { email: start?.email ?? "", password: "" },
    mode: "onSubmit",
  });

  // logIn de core = token() + GET /v1/auth/me. Devuelve la sesión + el `UserOut`
  // completo. La invalidación de cache vive en `useCompleteLogin`; react-doctor no la
  // ve a través del helper → falso positivo.
  // react-doctor-disable-next-line react-doctor/query-mutation-missing-invalidation
  const mutation = useMutation({
    mutationFn: (values: LoginValues): Promise<LoginResult> => logIn(values),
    // Las `variables` llevan la contraseña: que no queden en el MutationCache.
    gcTime: 0,
    onSuccess: completeLogin,
    onError: (error) => bindServerError(error, form.setError),
  });

  const onSubmit: SubmitHandler<LoginValues> = (values) => mutation.mutate(values);

  // Memoizado: ver nota en SignupForm (StepFooter recibe JSX por prop).
  const customNext = useMemo(
    () => (
      <Button
        type="submit"
        fullWidth
        disabled={mutation.isPending}
        form="login-form"
        className="sm:w-auto sm:min-w-[220px]"
      >
        {mutation.isPending ? "Iniciando sesión…" : "Iniciar sesión"}
      </Button>
    ),
    [mutation.isPending],
  );

  return (
    <StepShell
      hero
      title={AUTH_STEP_COPY.login.title}
      footer={<StepFooter customNext={customNext} />}
      after={
        <>
          <GoogleSignIn mode="login" onLinked={onLinked} />
          <div className={FEATURES.newDesign ? undefined : "pt-2"}>
            <AuthModeSwitchLink mode="login" onChange={onSwitch} />
          </div>
        </>
      }
    >
      {start?.notice ? (
        <DelayedStatus
          text={start.notice === "reset" ? PASSWORD_RESET_DONE_COPY : SIGNUP_LOGIN_FAILED_COPY}
        />
      ) : sessionEnded ? (
        <DelayedStatus text={SESSION_ENDED_COPY} />
      ) : null}
      <form
        id="login-form"
        onSubmit={form.handleSubmit(onSubmit)}
        noValidate
        className="flex flex-col gap-5"
      >
        <StepField
          label="Email"
          type="email"
          autoComplete="email"
          autoFocus={!start?.email}
          placeholder="vos@ejemplo.com"
          error={form.formState.errors.email?.message}
          {...form.register("email")}
        />
        <StepField
          label="Contraseña"
          type="password"
          autoComplete="current-password"
          autoFocus={Boolean(start?.email)}
          placeholder="Tu contraseña"
          error={form.formState.errors.password?.message}
          {...form.register("password")}
        />
      </form>
      <div>
        <Button
          variant="subtle"
          onClick={() => onForgot(form.getValues("email"))}
          className="text-body-sm"
        >
          ¿Te olvidaste la contraseña?
        </Button>
      </div>
    </StepShell>
  );
}

// ============================================================
// Google (ADR-032 D1)
// ============================================================

/**
 * Cierra un login (con contraseña o con Google) que ya tiene la sesión y el `me`.
 *
 * G3b — recuperación de perfil: un usuario que YA completó el onboarding (otro
 * dispositivo) no debe rehacerlo. Hidratamos el user store + a11y desde el `me`
 * (gap-fill, sin pisar lo local) y vamos directo a la app. Si no completó, el token va
 * al draft, el wizard continúa y al cerrar `submitOnboarding` persiste todo. Una cuenta
 * nueva de Google cae acá: el backend no avisa que la creó, se decide por el `me`.
 */
function useCompleteLogin(): (session: LoginResult) => void {
  const router = useRouter();
  const { next } = useOnboardingNav("auth");
  const queryClient = useQueryClient();
  const setAuth = useOnboardingStore((s) => s.setAuth);

  return useCallback(
    (session: LoginResult) => {
      markKnownAccount();
      noteSessionEnded(false);
      if (session.user.onboarding_completed) {
        recoverProfileFromLogin(session);
        // Invalidar DESPUÉS de que recoverProfileFromLogin setee el token: así un
        // refetch posterior usa el Bearer del usuario, no el vacío.
        invalidateUserScopedQueries(queryClient);
        router.replace(entryPath());
        return;
      }
      // A quien entró con Google, el popup del calendario le sugiere esa misma cuenta.
      rememberGoogleLoginHint(session.user.has_google ? session.user.email : null);
      // Login cruza el borde de identidad: limpiamos los caches por usuario para no
      // mostrar datos de otra sesión.
      setAuth({
        userId: session.userId,
        token: session.token,
        refreshToken: session.refreshToken,
        mode: "login",
      });
      invalidateUserScopedQueries(queryClient);
      next();
    },
    [next, queryClient, router, setAuth],
  );
}

type GoogleSignInProps = { mode: AuthMode; onLinked: (session: GoogleLoginResult) => void };

/** El botón de Google solo existe si la web tiene el Client ID (si no, ni se carga el script). */
function GoogleSignIn({ mode, onLinked }: GoogleSignInProps) {
  const clientId = env.NEXT_PUBLIC_GOOGLE_CLIENT_ID;
  if (!clientId) return null;
  return <GoogleSignInSection clientId={clientId} mode={mode} onLinked={onLinked} />;
}

function GoogleSignInSection({
  clientId,
  mode,
  onLinked,
}: GoogleSignInProps & { clientId: string }) {
  const completeLogin = useCompleteLogin();

  // La invalidación de cache vive en `useCompleteLogin` → falso positivo de react-doctor.
  // react-doctor-disable-next-line react-doctor/query-mutation-missing-invalidation
  const mutation = useMutation({
    mutationFn: (credential: string): Promise<GoogleLoginResult> => logInWithGoogle(credential),
    // Nunca reintentar: el backend marca el token como usado antes de resolver la cuenta, así
    // que un reintento con la misma credencial daría 401. Cada intento sale de un clic nuevo.
    retry: false,
    // Las `variables` llevan el ID token: que no queden en el MutationCache.
    gcTime: 0,
    onSuccess: (session) => {
      if (session.accountLinked) {
        onLinked(session);
        return;
      }
      completeLogin(session);
    },
  });

  const onCredential = (credential: string) => {
    if (mutation.isPending) return;
    mutation.mutate(credential);
  };

  return (
    <div className={FEATURES.newDesign ? "y-onb-google" : "flex flex-col gap-3 pt-2"}>
      {/* Diseño nuevo: un «o» liviano entre la acción principal y la alternativa. */}
      {FEATURES.newDesign ? (
        <p className="y-onb-or">o</p>
      ) : (
        <p className="text-body-sm text-[var(--color-ink-soft)]">
          O seguí con tu cuenta de Google:
        </p>
      )}
      {/* Mientras hay un ingreso en curso el botón queda inerte: sin clics ni foco. */}
      <div inert={mutation.isPending} className={mutation.isPending ? "opacity-50" : undefined}>
        <GoogleSignInButton
          clientId={clientId}
          onCredential={onCredential}
          context={mode === "signup" ? "signup" : "signin"}
        />
      </div>
      {/* Región viva montada desde el principio: los lectores anuncian el cambio de texto. */}
      <p role="status" className="y-onb-live text-body-sm text-[var(--color-ink-soft)]">
        {mutation.isPending ? "Entrando con Google…" : ""}
      </p>
      {mutation.isError ? (
        <p role="alert" className="text-body-sm text-[var(--color-error)]">
          {googleSignInErrorMessage(mutation.error)}
        </p>
      ) : null}
    </div>
  );
}

/**
 * Aviso de una cuenta que el ingreso con Google unió: la contraseña dejó de valer. Reemplaza
 * al paso entero y lleva el foco a «Seguir», para no dejarlo perdido en el iframe de Google
 * que se desmontó.
 */
function AccountLinkedNotice({ session }: { session: GoogleLoginResult }) {
  const completeLogin = useCompleteLogin();
  return (
    <StepShell
      hero
      title="Tu cuenta quedó unida a Google"
      subtitle={GOOGLE_ACCOUNT_LINKED_COPY}
      footer={
        <StepFooter
          customNext={
            <Button
              autoFocus
              fullWidth
              onClick={() => completeLogin(session)}
              className="sm:w-auto sm:min-w-[220px]"
            >
              Seguir
            </Button>
          }
        />
      }
    >
      {null}
    </StepShell>
  );
}

// ============================================================
// Sub-componentes
// ============================================================

/**
 * Aviso en una región viva que nace vacía y se llena enseguida: muchos lectores de pantalla
 * no anuncian una región que se monta ya con texto, y acá el foco salta a la contraseña.
 */
function DelayedStatus({ text }: { text: string }) {
  const [shown, setShown] = useState("");
  useEffect(() => {
    const id = window.setTimeout(() => setShown(text), 100);
    return () => window.clearTimeout(id);
  }, [text]);
  return (
    <p role="status" className="text-body-sm text-[var(--color-ink)]">
      {shown}
    </p>
  );
}

/**
 * Invalida los caches de TanStack scoped por usuario tras un cambio de
 * identidad (signup/login). No hay query "me" en core (el perfil vive en el
 * user store), pero hoy/agenda/memoria/sesiones sí cachean datos por usuario:
 * limpiarlos evita que la siguiente vista muestre datos de otra sesión.
 * Invalidación por prefijo (TanStack matchea por inicio del array).
 */
function invalidateUserScopedQueries(queryClient: QueryClient): void {
  queryClient.invalidateQueries({ queryKey: qk.today.tasks() });
  queryClient.invalidateQueries({ queryKey: qk.today.suggestions() });
  queryClient.invalidateQueries({ queryKey: qk.today.recap() });
  queryClient.invalidateQueries({ queryKey: qk.agenda.all() });
  queryClient.invalidateQueries({ queryKey: qk.memory.all() });
  queryClient.invalidateQueries({ queryKey: qk.sessions.all() });
  queryClient.invalidateQueries({ queryKey: qk.integrations.googleCalendar() });
}

/**
 * Switch textual entre signup ↔ login. Intencionalmente NO es un
 * `role="tablist"`: no hay paneles separados, solo dos modos del mismo
 * form. Si en algún momento se rediseña como tabs reales (con role=tab
 * + aria-controls + arrow-key nav), renombrar a `AuthModeTabs`.
 *
 * Alineado a la izquierda — antes quedaba "centrado" mezclado con un
 * título a la izquierda, rompiendo la grilla.
 */
function AuthModeSwitchLink({ mode, onChange }: { mode: AuthMode; onChange: () => void }) {
  return (
    <div className="flex items-baseline gap-2 text-body-sm text-[var(--color-ink-soft)]">
      <span>{mode === "signup" ? "¿Ya tenés cuenta?" : "¿Primera vez?"}</span>
      <Button variant="subtle" onClick={onChange} className="text-body-sm">
        {mode === "signup" ? "Iniciar sesión" : "Crear cuenta"}
      </Button>
    </div>
  );
}

/**
 * Toma un error de la mutation y lo pega a los campos del form si
 * coincide con un `field` del ApiErrorBody. Si es un error sin field,
 * va al campo `password` como fallback (la decisión de UX es no exponer
 * "este email no existe" para no enumerar).
 *
 * El backend real responde FastAPI-style: el 409 de `/register` (email ya
 * registrado) y el 401 uniforme de `/token` traen `{ detail: string }` sin
 * `field`, así que caen al fallback a `password` — que es justamente lo que
 * queremos para no enumerar cuentas. Un `detail` que no es texto (por ejemplo el 403
 * `{ code, message }` del registro por invitación, si el backend lo prende) usa su
 * `message` o un texto genérico: nunca se pasa un objeto como mensaje.
 */
type SetErrorFn = (name: "email" | "password", value: { message: string }) => void;

function bindServerError(error: unknown, setError: SetErrorFn): void {
  if (!(error instanceof ApiError)) {
    setError("password", {
      message: "Algo no anduvo. Probá de nuevo en un momento.",
    });
    return;
  }
  const body = error.body as Partial<ApiErrorBody> | null;
  const detail = detailMessage(body?.detail);
  if (body && typeof body === "object" && "field" in body && body.field) {
    const field = body.field === "email" ? "email" : "password";
    setError(field, { message: detail ?? "Revisá este campo." });
    return;
  }
  setError("password", {
    message: detail ?? "No pude validar tus datos. Probá de nuevo.",
  });
}

/** El `detail` del backend como texto: el string tal cual o el `message` de un objeto. */
function detailMessage(detail: unknown): string | undefined {
  if (typeof detail === "string") return detail;
  if (detail && typeof detail === "object" && "message" in detail) {
    const { message } = detail as { message: unknown };
    if (typeof message === "string") return message;
  }
  return undefined;
}
