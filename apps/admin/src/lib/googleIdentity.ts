/*
 * Cargador de Google Identity Services (GIS) para «Entrar con Google» (ADR-032 D1).
 * Copia mínima del de la web (el admin no importa de `apps/web`): solo el botón, sin One
 * Tap. El script lo sirve Google; los tipos son los que se usan.
 */

const GSI_SCRIPT_SRC = "https://accounts.google.com/gsi/client?hl=es-419";

export type GoogleCredentialResponse = {
  /** El ID token (JWT) que se manda al backend. */
  credential: string;
};

export type GoogleIdConfiguration = {
  client_id: string;
  callback: (response: GoogleCredentialResponse) => void;
  context?: "signin" | "signup" | "use";
  ux_mode?: "popup" | "redirect";
  auto_select?: boolean;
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
 * Carga el script de GIS una sola vez por página y devuelve `google.accounts.id`. Si la
 * carga falla, la promesa se rechaza y el próximo llamado vuelve a intentar.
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
