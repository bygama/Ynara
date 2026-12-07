// Opciones de los selectores de la pantalla Vos. Viven aparte para que TuView
// no pase el tope de 500 líneas por archivo (AI-GUIDELINES #3).

export const TEXT_SIZE_OPTIONS = [
  { value: "sm" as const, label: "Chico" },
  { value: "md" as const, label: "Normal" },
  { value: "lg" as const, label: "Grande" },
] as const;

// Título de la sección y nombre del grupo de opciones para lectores de pantalla:
// el mismo texto, escrito una sola vez.
export const SENSITIVE_RETENTION_LABEL = "Cuánto tiempo guardar lo sensible";

export const RETENTION_OPTIONS = [
  { value: "30", label: "30 días" },
  { value: "90", label: "90 días" },
  { value: "180", label: "180 días" },
  { value: "365", label: "1 año" },
] as const;

export const THEME_OPTIONS = [
  { value: "light" as const, label: "Claro" },
  { value: "dark" as const, label: "Oscuro" },
  { value: "system" as const, label: "Sistema" },
] as const;

export type RetentionValue = "30" | "90" | "180" | "365";
