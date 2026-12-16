import type { EpisodicMemoryOut, ProceduralMemoryOut } from "@ynara/shared-schemas";
import { describe, expect, it } from "vitest";
import { presentDetail } from "./detail-presenter";

const ISO = "2026-12-15T21:10:00.000Z";
const UUID = "0193aaaa-bbbb-cccc-dddd-eeeeeeeeeeee";

function moment(topics: Record<string, unknown>, sensitive = false): EpisodicMemoryOut {
  return {
    id: UUID,
    user_id: UUID,
    session_id: UUID,
    summary: "El usuario contó que viene con poca energía.",
    is_sensitive: sensitive,
    retention_days: 180,
    occurred_at: ISO,
    topics,
    created_at: ISO,
    updated_at: ISO,
  };
}

function habit(value: Record<string, unknown>): ProceduralMemoryOut {
  return {
    id: UUID,
    user_id: UUID,
    key: "idioma_preferido",
    value,
    confidence: 0.8,
    last_reinforced_at: ISO,
    stale: false,
    created_at: ISO,
    updated_at: ISO,
  };
}

describe("presentDetail · temas de un momento", () => {
  // La forma que llega de producción (resumen episódico del backend).
  const real = moment({
    modo: "bienestar",
    tono: "vulnerable",
    temas: ["estado de ánimo bajo", "búsqueda de acompañamiento"],
  });

  it("una lista va como sus valores sueltos, sin rótulo y nunca como JSON", () => {
    const { tags } = presentDetail("episodic", real);
    expect(tags).toEqual(["Estado de ánimo bajo", "Búsqueda de acompañamiento"]);
    for (const tag of tags) expect(tag).not.toMatch(/[[\]{}"]/);
  });

  it("el tono no se muestra: es una lectura sobre la persona, no un tema", () => {
    const { tags } = presentDetail("episodic", real);
    expect(tags.join(" ")).not.toMatch(/vulnerable|tono/i);
    // Las claves son libres: se reconocen por su raíz.
    const otras = moment({ estado_emocional: "triste", Mood: "low", "estado de ánimo": "bajo" });
    expect(presentDetail("episodic", otras).tags).toEqual([]);
    // Una palabra que solo contiene la raíz sigue siendo un tema.
    expect(presentDetail("episodic", moment({ trabajo_autonomo: "sí" })).tags).toEqual([
      "Trabajo autonomo: sí",
    ]);
  });

  it("un recuerdo sensible no rotula sus temas: pueden ser una lectura sobre la persona", () => {
    const sensible = moment(
      { modo: "bienestar", temas: ["estado de ánimo bajo", "búsqueda de acompañamiento"] },
      true,
    );
    const detail = presentDetail("episodic", sensible);
    expect(detail.tags).toEqual([]);
    // El modo de la charla sí: dice de dónde salió, no qué le pasa a la persona.
    expect(detail.mode).toBe("bienestar");
  });

  it("el modo sale aparte, como id, solo si es uno conocido", () => {
    expect(presentDetail("episodic", real).mode).toBe("bienestar");
    expect(presentDetail("episodic", real).tags.join(" ")).not.toMatch(/bienestar|modo/i);
    expect(presentDetail("episodic", moment({ modo: " Estudio " })).mode).toBe("estudio");
    expect(presentDetail("episodic", moment({ modo: "inventado" })).mode).toBeUndefined();
    expect(presentDetail("episodic", moment({ modo: "toString" })).mode).toBeUndefined();
    expect(presentDetail("episodic", moment({})).mode).toBeUndefined();
  });

  it("un dato simple conserva su rótulo y un objeto anidado va sin llaves ni comillas", () => {
    const { tags } = presentDetail(
      "episodic",
      moment({ proyecto: "omi", lugar: { ciudad: "Bariloche", meses: ["enero", "febrero"] } }),
    );
    expect(tags).toEqual(["Proyecto: omi", "Lugar: ciudad Bariloche, meses enero, febrero"]);
  });

  it("descarta lo vacío y los nulos, y no repite un tema", () => {
    const { tags } = presentDetail(
      "episodic",
      moment({
        temas: ["salud", "", null, "salud"],
        tema: ["Salud"],
        vacio: [],
        nada: null,
        texto: "  ",
      }),
    );
    expect(tags).toEqual(["Salud"]);
  });

  it("números y sí/no se leen como texto", () => {
    const { tags } = presentDetail("episodic", moment({ personas: 3, urgente: true }));
    expect(tags).toEqual(["Personas: 3", "Urgente: Sí"]);
  });
});

describe("presentDetail · datos de una costumbre", () => {
  it("la clave es parte del contenido: cada dato con su rótulo, el tono incluido", () => {
    const { tags } = presentDetail("procedural", habit({ idioma: "es-AR", tono: "informal" }));
    expect(tags).toEqual(["Idioma: es-AR", "Tono: informal"]);
  });

  it("una lista va separada por coma y un objeto conserva sus subclaves, sin JSON", () => {
    const { tags } = presentDetail(
      "procedural",
      habit({ dias: ["lunes", "miércoles"], horario: { desde: "9 hs", hasta: "11 hs" } }),
    );
    expect(tags).toEqual(["Dias: lunes, miércoles", "Horario: desde 9 hs, hasta 11 hs"]);
  });
});
