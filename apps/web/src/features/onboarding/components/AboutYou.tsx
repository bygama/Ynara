"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  type Dedication,
  type FactsOutcome,
  submitOnboarding,
} from "@ynara/core/features/onboarding";
import { useRouter } from "next/navigation";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { VOS } from "@/components/frame/nav";
import { Button } from "@/components/kit/Button";
import { ChipGroup } from "@/components/kit/Chip";
import { Field, Input, Textarea } from "@/components/kit/Field";
import { useToast } from "@/components/kit/ToastStack";
import { useMe, useUpdatePreferences } from "@/features/profile/api";
import { SessionChangedError } from "@/lib/api";
import { qk } from "@/lib/queryKeys";
import { useA11yStore } from "@/stores/a11y";
import { useUserStore } from "@/stores/user";
import { useAboutLaterStore, useAboutPending } from "../aboutLater";
import { DEDICATION_OPTIONS, MOOD_OPTIONS } from "../constants";
import { saveErrorMessage } from "../hooks/useCompleteOnboarding";
import { useOnboardingStore } from "../store";
import "../onboarding.css";

const MAX_MOOD = 2;
/** Topes del backend. */
const MAX_FREE_TEXT = 160;
const MAX_ABOUT = 200;

/**
 * Lo que la bienvenida ya no pregunta, para contarlo cuando se quiera. Va en el mismo envío
 * que la bienvenida, y una sola vez: el backend siembra la memoria con el primero que trae
 * algo y saltea los siguientes. Por eso es un formulario entero y no se vuelve a ofrecer.
 */
export function AboutYou() {
  const router = useRouter();
  const pending = useAboutPending();

  // Quien ya lo contó no tiene nada que hacer acá: recién enviado, un enlace viejo, volver
  // atrás. Quien se fue antes de que termine de guardar no vuelve a esta pantalla.
  useEffect(() => {
    // react-doctor-disable-next-line react-doctor/nextjs-no-client-side-redirect
    if (!pending) router.replace(VOS.href);
  }, [pending, router]);

  return pending ? <AboutForm /> : null;
}

/** El servidor puede contestar bien sin haber guardado: qué hay que decir en cada caso. */
type Outcome = "saved" | "already" | "partial" | "paused";

function outcomeOf(facts: FactsOutcome): Outcome {
  if (facts.facts_skipped === "paused") return "paused";
  if (facts.facts_failed) return "partial";
  return facts.facts_skipped === "already_saved" ? "already" : "saved";
}

function AboutForm() {
  const toast = useToast();
  const queryClient = useQueryClient();
  const { refetch } = useMe({ enabled: false });
  const preferences = useUpdatePreferences();
  const [mood, setMood] = useState<string[]>([]);
  const [moodFreeText, setMoodFreeText] = useState("");
  const [dedication, setDedication] = useState<Dedication | null>(null);
  const [studyWhat, setStudyWhat] = useState("");
  const [workWhat, setWorkWhat] = useState("");
  const [purpose, setPurpose] = useState("");
  const [interests, setInterests] = useState("");

  const showStudy = dedication === "estudio" || dedication === "ambos";
  const showWork = dedication === "trabajo" || dedication === "ambos";
  const about = {
    dedication,
    studyWhat: showStudy ? studyWhat.trim() : "",
    workWhat: showWork ? workWhat.trim() : "",
    purpose: purpose.trim(),
    interests: interests.trim(),
  };
  const freeText = moodFreeText.trim();
  const empty = !mood.length && !freeText && !Object.values(about).some(Boolean);

  // Una API anterior podía guardar una parte de los hechos y no completar el resto: al
  // reintentar contesta que ya está.
  const partial = useRef(false);
  const save = useMutation({
    mutationFn: async ({ resume }: { resume: boolean }) => {
      const owner = useUserStore.getState().userId;
      if (resume) await preferences.mutateAsync({ memory_paused: false });
      // El envío repite nombre, modos y lectura: van los que tiene la cuenta ahora, que
      // pudieron cambiar en Vos o en otro dispositivo. Pedirlos también renueva la sesión.
      const { data: me } = await refetch({ throwOnError: true });
      const user = useUserStore.getState();
      // Entró otra cuenta mientras tanto: lo escrito no es de ella.
      if (user.userId !== owner) throw new SessionChangedError();
      if (me?.preferences.memory_paused) return { outcome: "paused" as const, owner };
      const { textSize, highContrast, motion } = useA11yStore.getState();
      const saved = me?.preferences.a11y;
      const result = await submitOnboarding({
        draft: {
          ...useOnboardingStore.getInitialState(),
          ...about,
          authedToken: user.token,
          displayName: me?.display_name || user.displayName,
          interestedModes: me?.preferences.interested_modes ?? user.interestedModes,
          mood,
          moodFreeText: freeText,
        },
        a11y: saved
          ? {
              textSize: saved.text_size,
              highContrast: saved.high_contrast,
              motion: saved.motion,
            }
          : { textSize, highContrast, motion },
      });
      return { outcome: outcomeOf(result), owner };
    },
    onSuccess: ({ outcome, owner }) => {
      const user = useUserStore.getState();
      // Si en el medio entró otra cuenta, no hay nada que contarle.
      if (user.userId === null || user.userId !== owner) return;
      queryClient.invalidateQueries({ queryKey: qk.memory.all() });
      if (outcome === "partial") partial.current = true;
      if (outcome === "paused" || outcome === "partial") return;
      if (outcome === "saved") {
        user.setMood(mood, freeText);
        user.setProfileContext(about);
      }
      useAboutLaterStore.getState().remove(owner);
      toast(
        outcome === "saved"
          ? "Gracias. Lo voy a tener en cuenta."
          : partial.current
            ? "Una parte ya la tengo y el resto no entró. Contámelo en una charla."
            : "Ya me habías contado de vos, así que dejé lo de antes. Lo ves en Memoria.",
      );
    },
  });

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!empty && !save.isPending) save.mutate({ resume: false });
  };

  return (
    <div className="y-col y-onb-later">
      <header className="y-head">
        <h1 className="y-title">Contame de vos</h1>
        <p className="y-muted">
          Para conocerte y acordarme de quién sos. Todo es opcional, y lo que me cuentes lo ves
          después en Memoria.
        </p>
      </header>
      <form onSubmit={onSubmit} noValidate>
        <Field
          group
          label="¿Cómo viene tu día, en general?"
          hint={mood.length < MAX_MOOD ? "Podés elegir hasta dos." : "Ya elegiste dos."}
        >
          {(control) => (
            <ChipGroup
              aria-labelledby={control["aria-labelledby"]}
              aria-describedby={control["aria-describedby"]}
              multiple
              options={MOOD_OPTIONS.map((o) => ({
                value: o.value,
                label: o.label,
                disabled: mood.length >= MAX_MOOD && !mood.includes(o.value),
              }))}
              value={mood}
              onChange={setMood}
            />
          )}
        </Field>
        <Textarea
          label="Algo más"
          placeholder="Si querés, contame algo más"
          rows={2}
          maxLength={MAX_FREE_TEXT}
          value={moodFreeText}
          onChange={(event) => setMoodFreeText(event.target.value)}
        />
        <Field group label="¿A qué te dedicás?">
          {(control) => (
            <ChipGroup
              aria-labelledby={control["aria-labelledby"]}
              options={DEDICATION_OPTIONS}
              value={dedication}
              onChange={setDedication}
            />
          )}
        </Field>
        {showStudy ? (
          <Input
            label="¿Qué estudiás?"
            placeholder="Ej. Ingeniería, Medicina…"
            maxLength={MAX_ABOUT}
            value={studyWhat}
            onChange={(event) => setStudyWhat(event.target.value)}
          />
        ) : null}
        {showWork ? (
          <Input
            label="¿De qué trabajás?"
            placeholder="Ej. Diseño, ventas…"
            maxLength={MAX_ABOUT}
            value={workWhat}
            onChange={(event) => setWorkWhat(event.target.value)}
          />
        ) : null}
        <Input
          label="¿Para qué querés usar Ynara?"
          placeholder="Ej. organizarme, estudiar mejor…"
          maxLength={MAX_ABOUT}
          value={purpose}
          onChange={(event) => setPurpose(event.target.value)}
        />
        <Input
          label="¿Qué es lo que más te interesa?"
          placeholder="Ej. música, programación, deporte…"
          maxLength={MAX_ABOUT}
          value={interests}
          onChange={(event) => setInterests(event.target.value)}
        />
        {save.isError || save.data?.outcome === "partial" ? (
          <p role="alert" className="y-field-error">
            {save.isError
              ? saveErrorMessage(save.error)
              : "No pude guardar todo. Lo que escribiste sigue acá: probá de nuevo en un rato."}
          </p>
        ) : null}
        {save.data?.outcome === "paused" ? (
          <div role="alert" className="y-head">
            <p>
              Tenés la memoria en pausa, así que no guardé nada de esto. Si sacás la pausa, lo
              guardo y vuelvo a aprender de lo que charlemos.
            </p>
            <div>
              <Button onClick={() => save.mutate({ resume: true })}>
                Sacar la pausa y guardar
              </Button>
            </div>
          </div>
        ) : null}
        <div className="y-onb-later-acts">
          <Button type="submit" variant="primary" disabled={empty || save.isPending}>
            {save.isPending ? "Guardando…" : "Guardar"}
          </Button>
        </div>
      </form>
    </div>
  );
}
