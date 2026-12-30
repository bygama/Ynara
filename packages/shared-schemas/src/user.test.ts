import { describe, expect, it } from "vitest";

import {
  AboutYouSchema,
  AccountDeleteRequestSchema,
  DeleteChallengeOutSchema,
  OnboardingIntakeSchema,
  OnboardingOutSchema,
  PreferencesPatchSchema,
  UserOutSchema,
  UserPreferencesSchema,
  UserUpdateSchema,
} from "./user";

const ISO = "2026-05-08T09:42:00+00:00";
const UUID = "0193aaaa-bbbb-cccc-dddd-eeeeeeeeeeee";

describe("UserUpdateSchema", () => {
  it("acepta un update parcial (solo display_name)", () => {
    expect(UserUpdateSchema.parse({ display_name: "Mateo" })).toEqual({ display_name: "Mateo" });
  });

  it("acepta un body vacío (no-op idempotente)", () => {
    expect(UserUpdateSchema.parse({})).toEqual({});
  });

  it("acepta retention en rango + onboarding_completed", () => {
    expect(
      UserUpdateSchema.parse({ retention_sensitive_days: 90, onboarding_completed: true }),
    ).toEqual({ retention_sensitive_days: 90, onboarding_completed: true });
  });

  it("rechaza retention fuera de 30..365", () => {
    expect(UserUpdateSchema.safeParse({ retention_sensitive_days: 10 }).success).toBe(false);
    expect(UserUpdateSchema.safeParse({ retention_sensitive_days: 400 }).success).toBe(false);
  });

  it("rechaza display_name inválido (muy corto)", () => {
    expect(UserUpdateSchema.safeParse({ display_name: "M" }).success).toBe(false);
    expect(UserUpdateSchema.safeParse({ display_name: "Mateo\0" }).success).toBe(false);
  });
});

describe("AccountDeleteRequestSchema", () => {
  it("acepta la contraseña tal cual, sin topes de largo (como el login)", () => {
    const long = "x".repeat(300);
    expect(AccountDeleteRequestSchema.parse({ password: long })).toEqual({ password: long });
  });

  it("rechaza la contraseña vacía o ausente", () => {
    expect(AccountDeleteRequestSchema.safeParse({ password: "" }).success).toBe(false);
    expect(AccountDeleteRequestSchema.safeParse({}).success).toBe(false);
  });

  it("rechaza campos de más (el backend tiene extra=forbid)", () => {
    expect(
      AccountDeleteRequestSchema.safeParse({ password: "secreta-123", confirm: true }).success,
    ).toBe(false);
  });

  it("acepta la confirmación con Google sola", () => {
    expect(AccountDeleteRequestSchema.parse({ google_credential: "id-token" })).toEqual({
      google_credential: "id-token",
    });
  });

  it("exige exactamente uno: ni los dos ni una credencial vacía o larga", () => {
    expect(
      AccountDeleteRequestSchema.safeParse({ password: "x", google_credential: "id-token" })
        .success,
    ).toBe(false);
    expect(AccountDeleteRequestSchema.safeParse({ google_credential: "" }).success).toBe(false);
    expect(
      AccountDeleteRequestSchema.safeParse({ google_credential: "x".repeat(8193) }).success,
    ).toBe(false);
  });

  it("rechaza un campo en null, como el backend", () => {
    expect(
      AccountDeleteRequestSchema.safeParse({ password: null, google_credential: "id-token" })
        .success,
    ).toBe(false);
    expect(AccountDeleteRequestSchema.safeParse({ password: null }).success).toBe(false);
  });
});

describe("DeleteChallengeOutSchema", () => {
  it("valida el nonce", () => {
    expect(DeleteChallengeOutSchema.parse({ nonce: "abc" })).toEqual({ nonce: "abc" });
    expect(DeleteChallengeOutSchema.safeParse({ nonce: "" }).success).toBe(false);
  });
});

describe("OnboardingOutSchema", () => {
  const user = {
    id: UUID,
    email: "ana@example.com",
    display_name: "Ana",
    onboarding_completed: true,
    retention_sensitive_days: 180,
    created_at: ISO,
    updated_at: ISO,
  };

  it("lleva cuánto se guardó; una API anterior no lo manda", () => {
    const facts = { facts_saved: 1, facts_failed: 4, facts_skipped: null };
    expect(OnboardingOutSchema.parse({ ...user, ...facts })).toMatchObject(facts);
    expect(OnboardingOutSchema.parse({ ...user, ...facts, facts_skipped: "paused" })).toMatchObject(
      { facts_skipped: "paused" },
    );
    expect(OnboardingOutSchema.parse(user).facts_saved).toBeUndefined();
  });

  it("rechaza una cuenta negativa o un motivo desconocido", () => {
    expect(OnboardingOutSchema.safeParse({ ...user, facts_failed: -1 }).success).toBe(false);
    expect(OnboardingOutSchema.safeParse({ ...user, facts_skipped: "otro" }).success).toBe(false);
  });
});

describe("UserOutSchema", () => {
  const valid = {
    id: UUID,
    email: "mateo@example.com",
    display_name: "Mateo",
    is_ephemeral: false,
    onboarding_completed: true,
    time_zone: "UTC",
    retention_sensitive_days: 365,
    preferences: {
      interested_modes: ["productividad", "estudio"],
      a11y: { text_size: "md", high_contrast: false, motion: "auto" },
    },
    created_at: ISO,
    updated_at: ISO,
    has_password: true,
    has_google: false,
  };

  it("acepta un UserOut válido con preferences pobladas", () => {
    expect(UserOutSchema.parse(valid)).toEqual(valid);
  });

  it("default is_ephemeral=false y time_zone=UTC cuando faltan (defensivo)", () => {
    const { is_ephemeral: _e, time_zone: _t, ...rest } = valid;
    const parsed = UserOutSchema.parse(rest);
    expect(parsed.is_ephemeral).toBe(false);
    expect(parsed.time_zone).toBe("UTC");
  });

  it("default has_password y has_google en false cuando faltan (respuestas viejas)", () => {
    const { has_password: _p, has_google: _g, ...rest } = valid;
    const parsed = UserOutSchema.parse(rest);
    expect(parsed.has_password).toBe(false);
    expect(parsed.has_google).toBe(false);
  });

  it("default preferences a {} cuando la clave falta (defensivo)", () => {
    const { preferences: _omit, ...rest } = valid;
    expect(UserOutSchema.parse(rest).preferences).toEqual({});
  });

  it("acepta preferences vacío (filas pre-onboarding)", () => {
    expect(UserOutSchema.parse({ ...valid, preferences: {} }).preferences).toEqual({});
  });

  it("rechaza un modo inválido en preferences.interested_modes", () => {
    expect(
      UserOutSchema.safeParse({ ...valid, preferences: { interested_modes: ["nope"] } }).success,
    ).toBe(false);
  });

  it("rechaza email inválido", () => {
    expect(UserOutSchema.safeParse({ ...valid, email: "no-email" }).success).toBe(false);
  });

  it("rechaza id no-UUID", () => {
    expect(UserOutSchema.safeParse({ ...valid, id: "123" }).success).toBe(false);
  });
});

describe("AboutYouSchema", () => {
  const valid = {
    dedication: "ambos",
    studyWhat: "ingenieria",
    workWhat: "freelance",
    purpose: "organizarme",
    interests: "musica",
  };

  it("acepta un about completo", () => {
    expect(AboutYouSchema.parse(valid)).toEqual(valid);
  });

  it("acepta dedication null + free-text vacío (sobre-vos en blanco)", () => {
    const blank = {
      dedication: null,
      studyWhat: "",
      workWhat: "",
      purpose: "",
      interests: "",
    };
    expect(AboutYouSchema.parse(blank)).toEqual(blank);
  });

  it("rechaza dedication fuera del enum", () => {
    expect(AboutYouSchema.safeParse({ ...valid, dedication: "vacaciones" }).success).toBe(false);
  });

  it("rechaza free-text > 200 (anti-inflado del body)", () => {
    expect(AboutYouSchema.safeParse({ ...valid, purpose: "a".repeat(201) }).success).toBe(false);
  });
});

describe("OnboardingIntakeSchema", () => {
  const valid = {
    displayName: "Mateo",
    mood: ["tranquilo"],
    moodFreeText: "arrancando",
    interestedModes: ["productividad", "estudio"],
    a11y: { textSize: "md", highContrast: false, motion: "auto" },
    about: {
      dedication: "estudio",
      studyWhat: "ingenieria",
      workWhat: "",
      purpose: "organizarme",
      interests: "running",
    },
  };

  it("acepta un intake completo", () => {
    expect(OnboardingIntakeSchema.safeParse(valid).success).toBe(true);
  });

  it("acepta about null (sobre-vos saltado) y moodFreeText ausente", () => {
    const { moodFreeText: _omit, ...rest } = valid;
    expect(OnboardingIntakeSchema.safeParse({ ...rest, about: null }).success).toBe(true);
  });

  it("rechaza interestedModes vacío (gate del step modos)", () => {
    expect(OnboardingIntakeSchema.safeParse({ ...valid, interestedModes: [] }).success).toBe(false);
  });

  it("rechaza un modo inexistente", () => {
    expect(
      OnboardingIntakeSchema.safeParse({ ...valid, interestedModes: ["inventado"] }).success,
    ).toBe(false);
  });
});

describe("PreferencesPatchSchema", () => {
  it("acepta los ajustes de Vos, en parte", () => {
    const body = {
      theme: "dark" as const,
      a11y: { text_size: "lg" as const },
      hands_free: true,
      speak_replies: false,
      voice_speed: 1.2,
      memory_paused: true,
    };
    expect(PreferencesPatchSchema.parse(body)).toEqual(body);
  });

  it("viaja dentro de UserUpdateSchema", () => {
    const body = { preferences: { memory_paused: true } };
    expect(UserUpdateSchema.parse(body)).toEqual(body);
  });

  it("rechaza claves desconocidas y lo del onboarding", () => {
    expect(() => PreferencesPatchSchema.parse({ colour: "red" })).toThrow();
    expect(() => PreferencesPatchSchema.parse({ interested_modes: ["vida"] })).toThrow();
    expect(() => PreferencesPatchSchema.parse({ a11y: { font: "big" } })).toThrow();
  });

  it("acota la velocidad de la voz al deslizador (0.8 a 1.3)", () => {
    expect(PreferencesPatchSchema.parse({ voice_speed: 0.8 })).toEqual({ voice_speed: 0.8 });
    expect(PreferencesPatchSchema.parse({ voice_speed: 1.3 })).toEqual({ voice_speed: 1.3 });
    expect(() => PreferencesPatchSchema.parse({ voice_speed: 0.5 })).toThrow();
    expect(() => PreferencesPatchSchema.parse({ voice_speed: 1.5 })).toThrow();
  });

  it("acepta null como «no tocar», igual que Pydantic", () => {
    const body = { theme: null, a11y: { text_size: null }, voice_speed: null, memory_paused: null };
    expect(PreferencesPatchSchema.parse(body)).toEqual(body);
    expect(PreferencesPatchSchema.parse({ a11y: null })).toEqual({ a11y: null });
  });

  it("rechaza un tema que no existe", () => {
    expect(() => PreferencesPatchSchema.parse({ theme: "sepia" })).toThrow();
  });

  it("acepta los avisos por tipo, y null como «no tocar»", () => {
    const body = { notify_reminders: false, notify_events: true, notify_daily: null };
    expect(PreferencesPatchSchema.parse(body)).toEqual(body);
    expect(() => PreferencesPatchSchema.parse({ notify_reminders: "si" })).toThrow();
    expect(() => PreferencesPatchSchema.parse({ notify_weekly: true })).toThrow();
  });
});

describe("UserOutSchema con los ajustes de Vos", () => {
  it("lee las preferencias guardadas", () => {
    const parsed = UserOutSchema.parse({
      id: UUID,
      email: "demo@example.com",
      display_name: "Demo",
      onboarding_completed: true,
      retention_sensitive_days: 180,
      preferences: {
        interested_modes: ["vida"],
        theme: "system",
        voice_speed: 0.9,
        memory_paused: true,
      },
      created_at: ISO,
      updated_at: ISO,
    });
    expect(parsed.preferences.theme).toBe("system");
    expect(parsed.preferences.memory_paused).toBe(true);
    expect(parsed.preferences.interested_modes).toEqual(["vida"]);
  });
});

describe("cuándo avisar", () => {
  it("acepta la anticipación y la hora de la mañana, al guardar y al leer", () => {
    const prefs = { notify_events_lead_min: 30, notify_daily_time: "07:05" };
    expect(PreferencesPatchSchema.parse(prefs)).toEqual(prefs);
    expect(UserPreferencesSchema.parse(prefs)).toEqual(prefs);
  });

  it.each([
    { notify_events_lead_min: 0 },
    { notify_events_lead_min: 20 },
    { notify_events_lead_min: "10" },
    { notify_daily_time: "04:55" },
    { notify_daily_time: "12:00" },
    { notify_daily_time: "08:33" },
    { notify_daily_time: "8:30" },
  ])("rechaza %o", (prefs) => {
    expect(PreferencesPatchSchema.safeParse(prefs).success).toBe(false);
  });
});

describe("UserPreferencesSchema: avisos", () => {
  it("lee los avisos por tipo, y una cuenta sin ellos sigue validando", () => {
    const prefs = { notify_reminders: false, notify_events: true, notify_daily: false };
    expect(UserPreferencesSchema.parse(prefs)).toEqual(prefs);
    expect(UserPreferencesSchema.parse({})).toEqual({});
  });
});
