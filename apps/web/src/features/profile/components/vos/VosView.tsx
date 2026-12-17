"use client";

import { useQueryClient } from "@tanstack/react-query";
import { DisplayNameSchema } from "@ynara/shared-schemas";
import { useRouter } from "next/navigation";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { useFrameActions } from "@/components/frame/FrameContext";
import { FrameSlot } from "@/components/frame/FrameSlot";
import { BrandSurface } from "@/components/kit/BrandSurface";
import { ConfirmModal } from "@/components/kit/ConfirmModal";
import { Segmented } from "@/components/kit/Segmented";
import { StackCards } from "@/components/kit/StackCards";
import { useToast } from "@/components/kit/ToastStack";
import { YnaraMark } from "@/components/ui/YnaraMark";
import { GuideSheet } from "@/features/guide/GuideSheet";
import { IosInstallSheet } from "@/features/install/components/IosInstallSheet";
import { useInstall } from "@/features/install/useInstall";
import { useMe, useUpdateMe } from "@/features/profile/api";
import {
  clampVoiceSpeed,
  useAccountPreferences,
  VOICE_SPEED_MAX,
  VOICE_SPEED_MIN,
} from "@/features/profile/useAccountPreferences";
import { FEATURES } from "@/lib/features";
import { clearWebSession } from "@/lib/session";
import {
  applyA11yClasses,
  type MotionPreference,
  type TextSize,
  useA11yStore,
} from "@/stores/a11y";
import { useShowReasoningStore } from "@/stores/showReasoning";
import { applyThemeClass, type ThemePreference, useThemeStore } from "@/stores/theme";
import { useUserStore } from "@/stores/user";
import { TEXT_SIZE_OPTIONS } from "../tu-options";
import { VosGroup, VosRow, VosSwitch } from "./parts";
import { VosDataGroup } from "./VosDataGroup";
import { VosPlanGroup } from "./VosPlanGroup";
import { VosPushGroup } from "./VosPushGroup";
import "../../profile.css";

const THEMES = [
  { value: "light", label: "Marfil" },
  { value: "dark", label: "Noche" },
  { value: "system", label: "Sistema" },
] as const satisfies readonly { value: ThemePreference; label: string }[];

const MOTIONS = [
  { value: "auto", label: "Auto" },
  { value: "normal", label: "Siempre" },
  { value: "reduce", label: "Menos" },
] as const satisfies readonly { value: MotionPreference; label: string }[];

type A11ySnapshot = { textSize: TextSize; highContrast: boolean; motion: MotionPreference };

/** El nombre de cada ajuste de accesibilidad en `preferences.a11y`. */
const A11Y_WIRE = {
  textSize: "text_size",
  highContrast: "high_contrast",
  motion: "motion",
} as const satisfies Record<keyof A11ySnapshot, string>;

/** `1,05×`: la velocidad como se lee. */
const formatSpeed = (value: number) => `${value.toFixed(2).replace(".", ",")}×`;

/** Cuánto espera el deslizador quieto antes de guardar (no un PATCH por paso). */
const SPEED_COMMIT_MS = 500;

/**
 * «Vos» del diseño nuevo (demo `views.js → tuView`): la cabecera de marca con la
 * insignia y tu nombre, y los grupos en dos columnas desde 1006 px. Lleva todo lo
 * que tenía la pantalla de siempre (nombre, tema, letra, contraste, movimiento,
 * razonamiento, retención, exportar, borrar memoria y cuenta, instalar, cerrar
 * sesión) más lo que viaja con la cuenta: voz y su velocidad, manos libres, leer
 * las respuestas, pausar la memoria y los avisos (con el interruptor del
 * dispositivo) y, con `FEATURES.paidPlan`, el plan (ADR-043). El tema y la
 * accesibilidad se aplican en el acto (store local) y además se guardan en la cuenta.
 */
// react-doctor-disable-next-line react-doctor/no-giant-component
export function VosView() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const toast = useToast();
  const { openVoice } = useFrameActions();
  const token = useUserStore((s) => s.token);
  const displayName = useUserStore((s) => s.displayName);
  const setDisplayName = useUserStore((s) => s.setDisplayName);
  const me = useMe({ enabled: Boolean(token) });
  const prefs = useAccountPreferences(me.data?.preferences);
  // Lo que vive solo en la cuenta (voz, pausa de la memoria, retención) no se
  // toca hasta saber qué tiene guardado: nunca se manda un cambio sobre un default.
  const accountReady = me.data !== undefined;
  const updateMe = useUpdateMe();

  const theme = useThemeStore((s) => s.theme);
  const setTheme = useThemeStore((s) => s.setTheme);
  const textSize = useA11yStore((s) => s.textSize);
  const highContrast = useA11yStore((s) => s.highContrast);
  const motion = useA11yStore((s) => s.motion);
  const setTextSize = useA11yStore((s) => s.setTextSize);
  const setHighContrast = useA11yStore((s) => s.setHighContrast);
  const setMotion = useA11yStore((s) => s.setMotion);
  const showReasoning = useShowReasoningStore((s) => s.enabled);
  const setShowReasoning = useShowReasoningStore((s) => s.setEnabled);
  const install = useInstall();

  const [logoutOpen, setLogoutOpen] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);

  // ── Apariencia: en el acto, y a la cuenta ─────────────────────────────────
  function pickTheme(next: ThemePreference) {
    const previous = theme;
    setTheme(next);
    applyThemeClass({ theme: next });
    prefs.save(
      { theme: next },
      {
        isCurrent: () => useThemeStore.getState().theme === next,
        revert: () => {
          setTheme(previous);
          applyThemeClass({ theme: previous });
        },
      },
    );
  }

  /** Cambia un ajuste de accesibilidad: en el acto y a la cuenta, solo ese campo. */
  function changeA11y<K extends keyof A11ySnapshot>(field: K, value: A11ySnapshot[K]) {
    const read = (): A11ySnapshot => {
      const s = useA11yStore.getState();
      return { textSize: s.textSize, highContrast: s.highContrast, motion: s.motion };
    };
    const apply = (v: A11ySnapshot[K]) => {
      if (field === "textSize") setTextSize(v as TextSize);
      else if (field === "highContrast") setHighContrast(v as boolean);
      else setMotion(v as MotionPreference);
      applyA11yClasses({ ...read(), [field]: v });
    };
    const previous = read()[field];
    apply(value);
    prefs.save(
      { a11y: { [A11Y_WIRE[field]]: value } },
      { isCurrent: () => read()[field] === value, revert: () => apply(previous) },
    );
  }

  // ── Voz: el deslizador guarda cuando queda quieto ─────────────────────────
  const [speedDraft, setSpeedDraft] = useState<number | null>(null);
  const speed = speedDraft ?? prefs.value.voice_speed;
  const speedTimer = useRef<number | null>(null);
  const speedPending = useRef<number | null>(null);
  const commitSpeed = useRef<(value: number) => void>(() => {});
  commitSpeed.current = (value) => {
    speedPending.current = null;
    setSpeedDraft(null);
    if (value !== prefs.value.voice_speed) prefs.set("voice_speed", value);
  };
  // Al irse de la pantalla con el deslizador recién movido, se guarda igual.
  useEffect(
    () => () => {
      if (speedTimer.current !== null) window.clearTimeout(speedTimer.current);
      if (speedPending.current !== null) commitSpeed.current(speedPending.current);
    },
    [],
  );
  function moveSpeed(raw: number) {
    const value = clampVoiceSpeed(raw);
    setSpeedDraft(value);
    speedPending.current = value;
    if (speedTimer.current !== null) window.clearTimeout(speedTimer.current);
    speedTimer.current = window.setTimeout(() => {
      speedTimer.current = null;
      commitSpeed.current(value);
    }, SPEED_COMMIT_MS);
  }

  function logout() {
    clearWebSession(queryClient);
    router.push("/onboarding");
  }

  const name = (displayName ?? "").trim();

  return (
    <div className="y-duo y-vos-view">
      <FrameSlot name="corner">{null}</FrameSlot>
      <FrameSlot name="stack">
        <StackCards
          memoryKey="vos-atajos"
          label="Lo tuyo en Ynara"
          cards={[
            {
              id: "memoria",
              meta: "Memoria",
              title: "Lo que recuerdo",
              sub: "Lo que sé de vos, conectado.",
              onClick: () => router.push("/memoria"),
            },
            {
              id: "voz",
              meta: "Voz",
              title: "Probá cómo sueno",
              sub: "Tocá y hablame.",
              onClick: () => openVoice(),
            },
            {
              id: "agenda",
              meta: "Agenda",
              title: "Tu semana",
              sub: "Lo que viene, en orden.",
              onClick: () => router.push("/agenda"),
            },
          ]}
        />
      </FrameSlot>

      <div className="y-duo-full">
        <BrandSurface waves="end" className="y-vos-hero">
          <span className="y-vos-badge" aria-hidden>
            <YnaraMark size={28} variant="mono-light" />
          </span>
          <div className="y-vos-hero-txt">
            <h1 className="y-title">{name || "Tu cuenta"}</h1>
            <p className="y-small">
              {name
                ? "Tu cuenta, tus ajustes y tus datos."
                : "Contame cómo te llamás y te saludo por tu nombre."}
            </p>
          </div>
        </BrandSurface>
      </div>

      <div className="y-duo-main">
        <VosGroup title="Cuenta">
          <NameField
            current={name}
            pending={updateMe.isPending}
            onSave={async (value) => {
              try {
                const updated = await updateMe.mutateAsync({ display_name: value });
                setDisplayName(updated.display_name ?? "");
                toast("Nombre guardado.");
                return true;
              } catch {
                toast("No se pudo guardar el nombre. Probá de nuevo.", { variant: "error" });
                return false;
              }
            }}
          />
          <VosRow
            title="Cerrar sesión"
            sub="Para seguir, vas a tener que entrar de nuevo."
            control={() => (
              <button
                type="button"
                className="y-btn y-btn-ghost y-btn-sm"
                aria-haspopup="dialog"
                onClick={() => setLogoutOpen(true)}
              >
                Cerrar sesión
              </button>
            )}
          />
        </VosGroup>

        {FEATURES.paidPlan ? <VosPlanGroup accountEmail={me.data?.email} /> : null}

        <VosGroup title="Apariencia">
          <VosRow
            title="Tema"
            control={() => (
              <Segmented label="Tema" options={THEMES} value={theme} onChange={pickTheme} />
            )}
          />
          <VosRow
            title="Texto"
            control={() => (
              <Segmented
                label="Tamaño del texto"
                options={TEXT_SIZE_OPTIONS}
                value={textSize}
                onChange={(value) => changeA11y("textSize", value)}
              />
            )}
          />
          <VosRow
            title="Movimiento"
            control={() => (
              <Segmented
                label="Movimiento"
                options={MOTIONS}
                value={motion}
                onChange={(value) => changeA11y("motion", value)}
              />
            )}
          />
          <VosRow
            title="Alto contraste"
            sub="Bordes y textos más definidos."
            control={({ label, hint }) => (
              <VosSwitch
                checked={highContrast}
                onChange={(on) => changeA11y("highContrast", on)}
                labelledBy={label}
                describedBy={hint}
              />
            )}
          />
          <VosRow
            title="Ver razonamiento"
            sub="Cómo pensé cada respuesta del chat, plegado arriba de ella."
            control={({ label, hint }) => (
              <VosSwitch
                checked={showReasoning}
                onChange={setShowReasoning}
                labelledBy={label}
                describedBy={hint}
              />
            )}
          />
        </VosGroup>

        <VosPushGroup prefs={prefs} ready={accountReady} />
      </div>

      <div className="y-duo-side">
        {me.isError && !accountReady ? (
          <div className="y-empty" role="alert">
            <b>No pude traer tus ajustes de la cuenta</b>
            <span>
              La voz, la pausa de la memoria y la retención quedan quietas hasta que lleguen.
            </span>
            <button
              type="button"
              className="y-btn y-btn-ghost y-btn-sm y-vos-retry"
              onClick={() => me.refetch()}
            >
              Reintentar
            </button>
          </div>
        ) : null}
        <VosGroup title="Voz">
          <VosRow
            title="Velocidad"
            sub={<span className="y-tnum">{formatSpeed(speed)}</span>}
            control={({ label }) => (
              <input
                type="range"
                className="y-vos-range"
                min={VOICE_SPEED_MIN}
                max={VOICE_SPEED_MAX}
                step={0.05}
                value={speed}
                aria-labelledby={label}
                aria-valuetext={formatSpeed(speed)}
                disabled={!accountReady}
                onChange={(event) => moveSpeed(Number(event.target.value))}
              />
            )}
          />
          <VosRow
            title="Leer las respuestas"
            sub="Leo en voz alta lo que te respondo en el chat."
            control={({ label, hint }) => (
              <VosSwitch
                checked={prefs.value.speak_replies}
                onChange={(on) => prefs.set("speak_replies", on)}
                labelledBy={label}
                describedBy={hint}
                disabled={!accountReady}
              />
            )}
          />
          <VosRow
            title="Manos libres"
            sub="Después de responder, vuelvo a escuchar."
            control={({ label, hint }) => (
              <VosSwitch
                checked={prefs.value.hands_free}
                onChange={(on) => prefs.set("hands_free", on)}
                labelledBy={label}
                describedBy={hint}
                disabled={!accountReady}
              />
            )}
          />
        </VosGroup>

        <VosGroup title="Ayuda">
          <VosRow
            title="Cómo usar Ynara"
            sub="Lo que podés pedirme, con ejemplos."
            control={() => (
              <button
                type="button"
                className="y-btn y-btn-ghost y-btn-sm"
                aria-haspopup="dialog"
                aria-label="Ver cómo usar Ynara"
                onClick={() => setGuideOpen(true)}
              >
                Ver
              </button>
            )}
          />
          <GuideSheet open={guideOpen} onClose={() => setGuideOpen(false)} />
        </VosGroup>

        <VosDataGroup
          memoryPaused={prefs.value.memory_paused}
          onMemoryPaused={(paused) => prefs.set("memory_paused", paused)}
          serverRetention={me.data?.retention_sensitive_days}
          ready={accountReady}
        />

        {install.mode !== "none" ? (
          <VosGroup title="Este dispositivo">
            <VosRow
              title="Instalar Ynara"
              sub="Con su propio ícono, sin la barra del navegador."
              control={() => (
                <button
                  type="button"
                  className="y-btn y-btn-ghost y-btn-sm"
                  onClick={install.start}
                >
                  Instalar
                </button>
              )}
            />
            <IosInstallSheet open={install.iosHelpOpen} onClose={install.closeIosHelp} />
          </VosGroup>
        ) : null}

        <p className="y-note">
          Ynara es una inteligencia artificial: no es una persona ni reemplaza a un profesional. Tus
          charlas, sus resúmenes y lo que aprendo de vos se guardan cifrados. Para responderte uso
          modelos de proveedores externos: les paso solo lo necesario, y solo trabajo con los que no
          entrenan con tus datos.
        </p>
      </div>

      <ConfirmModal
        open={logoutOpen}
        onClose={() => setLogoutOpen(false)}
        title="¿Cerrar sesión?"
        text="Vas a salir de tu cuenta. Para seguir, vas a tener que entrar de nuevo."
        confirm="Cerrar sesión"
        onConfirm={logout}
      />
    </div>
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
  onSave: (value: string) => Promise<boolean>;
}) {
  const id = useId();
  const [value, setValue] = useState(current);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const parsed = DisplayNameSchema.safeParse(value.trim());
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "Revisá el nombre.");
      return;
    }
    setError(null);
    await onSave(parsed.data);
  }

  return (
    <form className="y-row y-vos-stack" onSubmit={submit} noValidate>
      <div className="y-field y-vos-name">
        <label htmlFor={`${id}-n`}>Cómo te llamo</label>
        <div className="y-vos-name-row">
          <input
            id={`${id}-n`}
            className="y-input"
            value={value}
            placeholder="Tu nombre"
            maxLength={40}
            autoComplete="given-name"
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? `${id}-e` : undefined}
            disabled={pending}
            onChange={(event) => {
              setValue(event.target.value);
              setError(null);
            }}
          />
          <button
            type="submit"
            className="y-btn y-btn-ghost"
            disabled={pending || value.trim() === current}
          >
            {pending ? "Guardando…" : "Guardar"}
          </button>
        </div>
        {error ? (
          <p id={`${id}-e`} className="y-field-error" role="alert">
            {error}
          </p>
        ) : null}
      </div>
    </form>
  );
}
