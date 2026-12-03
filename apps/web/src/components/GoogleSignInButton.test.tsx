import { render, screen, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GoogleButtonConfiguration, GoogleIdConfiguration } from "@/lib/googleIdentity";
import { resetGoogleIdentityForTests } from "@/lib/googleIdentity";
import { GoogleSignInButton } from "./GoogleSignInButton";

function fakeGoogle() {
  const accountsId = {
    initialize: vi.fn<(config: GoogleIdConfiguration) => void>(),
    // Como el real, agrega su botón adentro del contenedor.
    renderButton: vi.fn((parent: HTMLElement, _options: GoogleButtonConfiguration) => {
      parent.appendChild(document.createElement("iframe"));
    }),
    cancel: vi.fn(),
  };
  window.google = { accounts: { id: accountsId } };
  return accountsId;
}

beforeEach(() => {
  resetGoogleIdentityForTests();
});

afterEach(() => {
  window.google = undefined;
  for (const script of document.head.querySelectorAll("script[src*='accounts.google.com']")) {
    script.remove();
  }
});

describe("GoogleSignInButton", () => {
  it("inicializa con el Client ID y dibuja un solo botón, sin One Tap, aun en StrictMode", async () => {
    const accountsId = fakeGoogle();
    render(
      <StrictMode>
        <GoogleSignInButton clientId="id.apps.example" onCredential={vi.fn()} />
      </StrictMode>,
    );

    await waitFor(() => expect(accountsId.renderButton).toHaveBeenCalled());
    expect(accountsId.renderButton).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("google-sign-in").childElementCount).toBe(1);
    const config = accountsId.initialize.mock.calls[0]?.[0];
    expect(config).toMatchObject({
      client_id: "id.apps.example",
      ux_mode: "popup",
      auto_select: false,
    });
    expect(config?.nonce).toBeUndefined();
    expect(accountsId.renderButton.mock.calls[0]?.[1]).toMatchObject({
      text: "continue_with",
      locale: "es-419",
    });
  });

  it("le pasa a Google el nonce del borrado y entrega cada credencial", async () => {
    const accountsId = fakeGoogle();
    const onCredential = vi.fn();
    render(
      <GoogleSignInButton clientId="id" onCredential={onCredential} nonce="nonce-sintetico" />,
    );

    await waitFor(() => expect(accountsId.initialize).toHaveBeenCalled());
    const config = accountsId.initialize.mock.calls.at(-1)?.[0];
    expect(config?.nonce).toBe("nonce-sintetico");
    config?.callback({ credential: "cred-1" });
    expect(onCredential).toHaveBeenCalledWith("cred-1");
  });

  it("una credencial que llega después de desmontar no se entrega", async () => {
    const accountsId = fakeGoogle();
    const onCredential = vi.fn();
    const { unmount } = render(<GoogleSignInButton clientId="id" onCredential={onCredential} />);

    await waitFor(() => expect(accountsId.initialize).toHaveBeenCalled());
    const config = accountsId.initialize.mock.calls.at(-1)?.[0];
    unmount();
    config?.callback({ credential: "cred-tarde" });

    expect(onCredential).not.toHaveBeenCalled();
  });

  it("si el script de Google no carga, avisa y no rompe la pantalla", async () => {
    render(<GoogleSignInButton clientId="id" onCredential={vi.fn()} />);

    const script = document.head.querySelector<HTMLScriptElement>(
      "script[src^='https://accounts.google.com/gsi/client']",
    );
    expect(script).not.toBeNull();
    script?.dispatchEvent(new Event("error"));

    expect(await screen.findByRole("status")).toHaveTextContent(
      "No pudimos cargar el botón de Google",
    );
    // El script que falló no queda en la página.
    expect(script?.isConnected).toBe(false);
  });
});
