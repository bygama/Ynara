import { ApiError } from "@ynara/core/api";
import { describe, expect, it, vi } from "vitest";
import { confirmAccountDeletion, deleteAccountErrorMessage } from "./deleteAccount";

/** 429 del backend con su `Retry-After` (en segundos). */
function tooManyAttempts(retryAfter: string): ApiError {
  return new ApiError(429, { detail: "x" }, undefined, new Headers({ "Retry-After": retryAfter }));
}

describe("deleteAccountErrorMessage", () => {
  it("403 → la contraseña no es correcta", () => {
    expect(deleteAccountErrorMessage(new ApiError(403, { detail: "contrasena incorrecta" }))).toBe(
      "La contraseña no es correcta.",
    );
  });

  it("429 con la ventana del backend (una hora) → dice cuánto esperar", () => {
    expect(deleteAccountErrorMessage(tooManyAttempts("3600"))).toBe(
      "Hubo varios intentos hace poco. Probá de nuevo en una hora, como mucho.",
    );
  });

  it("429 → la espera se redondea para arriba, en minutos u horas", () => {
    const wait = (retryAfter: string) =>
      deleteAccountErrorMessage(tooManyAttempts(retryAfter)).replace(
        /^Hubo varios intentos hace poco\. Probá de nuevo en (.+), como mucho\.$/,
        "$1",
      );
    expect(wait("45")).toBe("un minuto");
    expect(wait("840")).toBe("14 minutos");
    expect(wait("841")).toBe("15 minutos");
    expect(wait("3541")).toBe("una hora");
    expect(wait("3601")).toBe("2 horas");
  });

  it("429 sin Retry-After legible → no inventa un plazo", () => {
    expect(deleteAccountErrorMessage(new ApiError(429, null))).toBe(
      "Hubo varios intentos hace poco. Probá de nuevo en un rato.",
    );
    expect(deleteAccountErrorMessage(tooManyAttempts("pronto"))).toBe(
      "Hubo varios intentos hace poco. Probá de nuevo en un rato.",
    );
  });

  it("cualquier otro error → mensaje genérico", () => {
    expect(deleteAccountErrorMessage(new ApiError(500, null))).toBe(
      "No se pudo borrar tu cuenta. Intentá de nuevo.",
    );
    expect(deleteAccountErrorMessage(new Error("red"))).toBe(
      "No se pudo borrar tu cuenta. Intentá de nuevo.",
    );
  });
});

describe("confirmAccountDeletion", () => {
  it("manda la contraseña y recién con el 204 da la cuenta por borrada", async () => {
    let finish = () => {};
    const request = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const sent: unknown[] = [];
    const onDeleted = vi.fn();

    const pending = confirmAccountDeletion("secreta-123", {
      deleteAccount: (input) => {
        sent.push(input);
        return request;
      },
      onDeleted,
    });
    await Promise.resolve();

    expect(sent).toEqual([{ password: "secreta-123" }]);
    expect(onDeleted).not.toHaveBeenCalled();

    finish();

    expect(await pending).toBeNull();
    expect(onDeleted).toHaveBeenCalledTimes(1);
  });

  it("si el borrado falla, devuelve el motivo y no da la cuenta por borrada", async () => {
    const onDeleted = vi.fn();

    const message = await confirmAccountDeletion("otra-cosa", {
      deleteAccount: async () => {
        throw new ApiError(403, { detail: "contrasena incorrecta" });
      },
      onDeleted,
    });

    expect(message).toBe("La contraseña no es correcta.");
    expect(onDeleted).not.toHaveBeenCalled();
  });
});
