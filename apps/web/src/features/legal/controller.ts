/**
 * Quién responde por los datos (Ley 25.326) y a dónde se escribe. Lo decide Mateo:
 * no se inventa. Si vuelve a decir «PENDIENTE», `controller.test.ts` falla y la página no
 * se publica.
 */
export const PRIVACY_CONTROLLER = {
  name: "Mateo Sonzogni",
  email: "mateogabus@gmail.com",
} as const;
