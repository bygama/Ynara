"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { useFrameActions } from "@/components/frame/FrameContext";
import { FrameSlot } from "@/components/frame/FrameSlot";
import { BrandSurface } from "@/components/kit/BrandSurface";
import { Segmented } from "@/components/kit/Segmented";
import { StackCards } from "@/components/kit/StackCards";
import { LoadError } from "@/components/kit/States";
import { Disclosure } from "@/components/kit/Tabs";
import { Switch } from "@/components/kit/Toggle";
import { YnaraMark } from "@/components/ui/YnaraMark";
import { useMe } from "@/features/profile/api";
import {
  clampVoiceSpeed,
  useAccountPreferences,
  VOICE_SPEED_MAX,
  VOICE_SPEED_MIN,
} from "@/features/profile/useAccountPreferences";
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
import { VosGroup, VosRow } from "./parts";
import { VosAccountGroup } from "./VosAccountGroup";
import { VosDangerGroup } from "./VosDangerGroup";
import { VosDataGroup } from "./VosDataGroup";
import { VosHelpGroup } from "./VosHelpGroup";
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
 * insignia y tu nombre, y las secciones en dos columnas desde 1006 px: cuenta y
 * seguridad, preferencias, avisos, datos y privacidad, plan y ayuda. Lo que borra va
 * aparte y al final, también en el celular. El tema y la accesibilidad se aplican en el
 * acto (store local) y además se guardan en la cuenta.
 */
// react-doctor-disable-next-line react-doctor/no-giant-component
export function VosView() {
  const router = useRouter();
  const { openVoice } = useFrameActions();
  const token = useUserStore((s) => s.token);
  const displayName = useUserStore((s) => s.displayName);
  const me = useMe({ enabled: Boolean(token) });
  const prefs = useAccountPreferences(me.data?.preferences);
  // Lo que vive solo en la cuenta (voz, pausa de la memoria, retención) no se
  // toca hasta saber qué tiene guardado: nunca se manda un cambio sobre un default.
  const accountReady = me.data !== undefined;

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

      {me.isError && !accountReady ? (
        <div className="y-duo-full">
          <LoadError title="No pude traer tus ajustes de la cuenta" onRetry={() => me.refetch()}>
            Tu mail, la contraseña, la voz y los ajustes de privacidad quedan quietos hasta que
            lleguen.
          </LoadError>
        </div>
      ) : null}

      <div className="y-duo-main">
        <VosAccountGroup me={me.data} />

        <VosGroup title="Preferencias">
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
            title="Leer las respuestas"
            sub="Leo en voz alta lo que te respondo en el chat."
            control={({ label, hint }) => (
              <Switch
                checked={prefs.value.speak_replies}
                onChange={(on) => prefs.set("speak_replies", on)}
                aria-labelledby={label}
                aria-describedby={hint}
                disabled={!accountReady}
              />
            )}
          />
          <VosRow
            title="Manos libres"
            sub="Después de responder, vuelvo a escuchar."
            control={({ label, hint }) => (
              <Switch
                checked={prefs.value.hands_free}
                onChange={(on) => prefs.set("hands_free", on)}
                aria-labelledby={label}
                aria-describedby={hint}
                disabled={!accountReady}
              />
            )}
          />
          {/* Lo que se toca una vez: plegado, y el rótulo dice qué hay adentro. */}
          <Disclosure
            className="y-vos-more"
            summary="Contraste, movimiento, velocidad de la voz y razonamiento"
          >
            <VosRow
              title="Alto contraste"
              sub="Bordes y textos más definidos."
              control={({ label, hint }) => (
                <Switch
                  checked={highContrast}
                  onChange={(on) => changeA11y("highContrast", on)}
                  aria-labelledby={label}
                  aria-describedby={hint}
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
              title="Velocidad de la voz"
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
              title="Ver razonamiento"
              sub="Cómo pensé cada respuesta del chat, plegado arriba de ella."
              control={({ label, hint }) => (
                <Switch
                  checked={showReasoning}
                  onChange={setShowReasoning}
                  aria-labelledby={label}
                  aria-describedby={hint}
                />
              )}
            />
          </Disclosure>
        </VosGroup>

        <VosPushGroup prefs={prefs} ready={accountReady} />
      </div>

      <div className="y-duo-side">
        <VosDataGroup
          memoryPaused={prefs.value.memory_paused}
          onMemoryPaused={(paused) => prefs.set("memory_paused", paused)}
          serverRetention={me.data?.retention_sensitive_days}
          ready={accountReady}
        />
        <VosPlanGroup accountEmail={me.data?.email} />
        <VosHelpGroup />
        <p className="y-note">
          Ynara es una inteligencia artificial: no es una persona ni reemplaza a un profesional. Tus
          charlas, sus resúmenes y lo que aprendo de vos se guardan cifrados. Para responderte uso
          modelos de proveedores externos: les paso solo lo necesario, y solo trabajo con los que no
          entrenan con tus datos.
        </p>
      </div>

      <div className="y-duo-full">
        <VosDangerGroup />
      </div>
    </div>
  );
}
