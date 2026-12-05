import { create } from "zustand";
import { isIosDevice, isRunningInstalled } from "./platform";

/**
 * El aviso con el que Chrome, Edge y otros navegadores dicen «esta web se puede
 * instalar». No es estándar (Safari y Firefox no lo tienen), así que TypeScript no
 * lo trae: acá va solo lo que se usa.
 */
export interface InstallPromptEvent extends Event {
  /** Muestra el cartel de instalación del navegador. Sirve una sola vez. */
  prompt(): Promise<unknown>;
  readonly userChoice: Promise<{ outcome: string }>;
}

/**
 * Qué se le puede ofrecer a la persona:
 * - `prompt`: un botón que abre el cartel de instalación del navegador.
 * - `ios`: los pasos a mano (en iPhone y iPad no hay cartel).
 * - `none`: nada, porque ya está instalada o este navegador no deja.
 */
export type InstallMode = "none" | "prompt" | "ios";

type InstallState = {
  /** El aviso guardado del navegador, si esta web se puede instalar con un botón. */
  promptEvent: InstallPromptEvent | null;
  /** iPhone o iPad. */
  ios: boolean;
  /** La web ya corre instalada, o se acaba de instalar. */
  installed: boolean;
};

export const useInstallStore = create<InstallState>(() => ({
  promptEvent: null,
  ios: false,
  installed: false,
}));

export function selectInstallMode(state: InstallState): InstallMode {
  if (state.installed) return "none";
  if (state.promptEvent) return "prompt";
  return state.ios ? "ios" : "none";
}

/**
 * Empieza a escuchar al navegador y devuelve cómo dejar de hacerlo.
 *
 * Se llama apenas carga la web (`app/providers.tsx`), no desde la pantalla que
 * muestra el botón: el aviso llega una sola vez y temprano, y para cuando esa
 * pantalla existe ya se habría perdido.
 */
export function watchInstall(win: Window): () => void {
  useInstallStore.setState({
    ios: isIosDevice(win.navigator.userAgent, win.navigator.maxTouchPoints),
    installed: isRunningInstalled(win),
  });

  const onPrompt = (event: Event) => {
    // Sin esto, en el celular Chrome muestra su cartel cuando él quiere. Guardado,
    // aparece cuando la persona toca «Instalar».
    event.preventDefault();
    useInstallStore.setState({ promptEvent: event as InstallPromptEvent });
  };
  const onInstalled = () => useInstallStore.setState({ promptEvent: null, installed: true });

  win.addEventListener("beforeinstallprompt", onPrompt);
  win.addEventListener("appinstalled", onInstalled);
  return () => {
    win.removeEventListener("beforeinstallprompt", onPrompt);
    win.removeEventListener("appinstalled", onInstalled);
  };
}

let asking = false;

/**
 * Abre el cartel de instalación del navegador. Devuelve si la persona aceptó.
 * Hay que llamarla desde un toque o un clic: el navegador no lo deja de otra forma.
 */
export async function promptInstall(): Promise<boolean> {
  const event = useInstallStore.getState().promptEvent;
  if (!event || asking) return false;
  asking = true;
  try {
    await event.prompt();
    const { outcome } = await event.userChoice;
    return outcome === "accepted";
  } catch {
    // El navegador se puede negar (por ejemplo, si el aviso ya se usó). No hay nada
    // para hacer: la persona todavía puede instalarla desde el menú del navegador.
    return false;
  } finally {
    asking = false;
    // El aviso sirve una sola vez. Si la persona lo descartó, el navegador manda
    // otro, y ese no se pisa.
    if (useInstallStore.getState().promptEvent === event) {
      useInstallStore.setState({ promptEvent: null });
    }
  }
}
