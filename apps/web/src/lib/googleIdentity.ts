/*
 * Cargador de Google Identity Services (GIS) para el botón «Continuar con Google»
 * (ADR-032 D1). Sin dependencias: el script lo sirve Google (no se autoaloja) y los tipos
 * son los mínimos que usamos, tomados de la referencia de la API de JavaScript de GIS.
 *
 * Solo el botón: no se usa One Tap (`prompt`) ni `auto_select`. Cada clic le pide a Google
 * un ID token nuevo, que el backend acepta una sola vez.
 */

const GSI_SCRIPT_SRC = "https://accounts.google.com/gsi/client?hl=es-419";

export type GoogleCredentialResponse = {
  /** El ID token (JWT) que se manda al backend. */
  credential: string;
  select_by?: string;
};

export type GoogleIdConfiguration = {
  client_id: string;
  callback: (response: GoogleCredentialResponse) => void;
  /** Para el borrado de cuenta: el desafío que el backend espera en el token (D6). */
  nonce?: string;
  context?: "signin" | "signup" | "use";
  ux_mode?: "popup" | "redirect";
  auto_select?: boolean;
  cancel_on_tap_outside?: boolean;
  itp_support?: boolean;
};

export type GoogleButtonConfiguration = {
  type?: "standard" | "icon";
  theme?: "outline" | "filled_blue" | "filled_black";
  size?: "large" | "medium" | "small";
  text?: "signin_with" | "signup_with" | "continue_with" | "signin";
  shape?: "rectangular" | "pill" | "circle" | "square";
  logo_alignment?: "left" | "center";
  width?: number;
  locale?: string;
};

export type GoogleAccountsId = {
  initialize: (config: GoogleIdConfiguration) => void;
  renderButton: (parent: HTMLElement, options: GoogleButtonConfiguration) => void;
  cancel: () => void;
};

/** Permiso único de Google Calendar (ADR-041 D1): ver los eventos, nada de escritura. */
export const GOOGLE_CALENDAR_SCOPE = "https://www.googleapis.com/auth/calendar.events.readonly";

/** Lo que devuelve el popup del cliente de código (`callback`). */
export type GoogleCodeResponse = {
  /** El código de un solo uso que se manda al backend. Ausente si hubo `error`. */
  code?: string;
  scope?: string;
  /** `access_denied` si la persona rechazó el permiso. */
  error?: string;
  error_description?: string;
};

/** Fallas del popup que Google avisa por `error_callback`. */
export type GoogleCodeClientError = {
  type: "popup_closed" | "popup_failed_to_open" | "unknown";
  message?: string;
};

export type GoogleCodeClientConfiguration = {
  client_id: string;
  scope: string;
  ux_mode: "popup";
  callback: (response: GoogleCodeResponse) => void;
  error_callback?: (error: GoogleCodeClientError) => void;
  /** Para sugerirle a quien entró con Google su misma cuenta. */
  login_hint?: string;
};

export type GoogleCodeClient = { requestCode: () => void };

export type GoogleAccountsOAuth2 = {
  initCodeClient: (config: GoogleCodeClientConfiguration) => GoogleCodeClient;
};

declare global {
  interface Window {
    google?: { accounts?: { id?: GoogleAccountsId; oauth2?: GoogleAccountsOAuth2 } };
  }
}

let loading: Promise<GoogleAccountsId> | null = null;

function readAccountsId(): GoogleAccountsId | null {
  return window.google?.accounts?.id ?? null;
}

/**
 * Carga el script de GIS una sola vez por página y devuelve `google.accounts.id`.
 *
 * Si la carga falla, la promesa se rechaza y el próximo llamado vuelve a intentar (no queda
 * cacheado el error).
 */
export function loadGoogleIdentity(): Promise<GoogleAccountsId> {
  const ready = readAccountsId();
  if (ready) return Promise.resolve(ready);
  if (loading) return loading;

  loading = new Promise<GoogleAccountsId>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = GSI_SCRIPT_SRC;
    script.async = true;
    script.onload = () => {
      const id = readAccountsId();
      if (id) {
        resolve(id);
      } else {
        reject(new Error("GIS cargó sin google.accounts.id"));
      }
    };
    script.onerror = () => {
      // Que el próximo intento no deje otro <script> muerto al lado de este.
      script.remove();
      reject(new Error("no se pudo cargar GIS"));
    };
    document.head.appendChild(script);
  }).catch((error: unknown) => {
    loading = null;
    throw error;
  });
  return loading;
}

/**
 * Carga GIS (el mismo script del botón) y devuelve `google.accounts.oauth2`, el cliente de
 * código del permiso del calendario (ADR-041 D1). Se llama al montar, no en el clic: el
 * popup tiene que abrirse dentro del gesto de la persona (`requestCode` va sincrónico).
 */
export async function loadGoogleOAuth2(): Promise<GoogleAccountsOAuth2> {
  await loadGoogleIdentity();
  const oauth2 = window.google?.accounts?.oauth2;
  if (!oauth2) throw new Error("GIS cargó sin google.accounts.oauth2");
  return oauth2;
}

/** Solo para tests: olvida la carga en curso. */
export function resetGoogleIdentityForTests(): void {
  loading = null;
}
