import { describe, expect, it } from "vitest";
import { plainText } from "./plainText";

describe("plainText", () => {
  it.each<[string, string, string]>([
    ["énfasis", "**Listo**, *agendado* y ~~viejo~~.", "Listo, agendado y viejo."],
    ["títulos y citas", "## Plan\n\n> Ojo", "Plan\n\nOjo"],
    ["listas", "* Uno\n* **Dos**\n  - Tres\n1. Primero", "- Uno\n- Dos\n  - Tres\n1. Primero"],
    ["tareas", "- [x] Hecho\n- [ ] Falta", "- Hecho\n- Falta"],
    ["enlaces", "Mirá [la nota](https://a.com/b).", "Mirá la nota (https://a.com/b)."],
    ["guiones bajos", "_Ojo_ con mi_variable_larga", "Ojo con mi_variable_larga"],
    ["código en línea", "Corré `npm test`.", "Corré npm test."],
    ["una cuenta", "3 * 4 * 5 = 60", "3 * 4 * 5 = 60"],
    ["tablas", "| Día | Hora |\n|---|---|\n| Lunes | 9 |", "Día\tHora\nLunes\t9"],
  ])("%s", (_, markdown, expected) => {
    expect(plainText(markdown)).toBe(expected);
  });

  it("el código queda como estaba, sin las cercas", () => {
    const code = "# comentario\nx = a ** b  # **no** es negrita\n";
    expect(plainText(`**Probá:**\n\n\`\`\`py\n${code}\`\`\`\n\nListo.`)).toBe(
      `Probá:\n\n${code}\n\nListo.`.replace(/\n{3,}/g, "\n\n"),
    );
  });

  it("un bloque sin cerrar (respuesta detenida) conserva su código", () => {
    expect(plainText("Va:\n```\nlet *a;")).toBe("Va:\nlet *a;");
  });
});
