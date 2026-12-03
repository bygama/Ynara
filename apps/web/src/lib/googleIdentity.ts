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

declare global {
  interface Window {
    google?: { accounts?: { id?: GoogleAccountsId } };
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

/** Solo para tests: olvida la carga en curso. */
export function resetGoogleIdentityForTests(): void {
  loading = null;
}
