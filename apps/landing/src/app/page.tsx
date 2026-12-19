import type { Viewport } from "next";
import { Asks } from "@/components/journey/Asks";
import { Bridge } from "@/components/journey/Bridge";
import { Closing } from "@/components/journey/Closing";
import { Hero } from "@/components/journey/Hero";
import { Price } from "@/components/journey/Price";
import { Recall } from "@/components/journey/Recall";
import { Screens } from "@/components/journey/Screens";
import { Thread } from "@/components/journey/Thread";
import { Yours } from "@/components/journey/Yours";

/** Los colores del navegador: esta página arranca clara, y el resto del sitio es oscuro. */
export const viewport: Viewport = { themeColor: "#e3dcd0", colorScheme: "light" };

/**
 * El inicio, contado con un hilo:
 *
 *   Hero     el lío entra por la izquierda y sale ordenado en el celular.
 *   Screens  del celular sale el hilo, junta las cuatro pantallas y explica cada una.
 *   Bridge   cómo era antes: el hilo sale enredado del celular y, mientras se lee, se tensa.
 *   Recall   el hilo se hunde en el agua y pasa derecho por lo que Ynara recuerda.
 *   Yours    el hilo se suelta y vuelve: lo que le contás lo cruza y sale cifrado.
 *   Price    el hilo cruza acostado, como una soga, y sostiene las etiquetas de precio.
 *   Asks     las preguntas, sin el hilo, que recién vuelve abajo del todo.
 *   Closing  el hilo termina en un rombo, que se abre: la invitación a usarla.
 */
export default function HomePage() {
  return (
    <>
      <Hero />
      <Thread>
        <Screens />
        <Bridge />
        <Recall />
        <Yours />
        <Price />
        <Asks />
        <Closing />
      </Thread>
    </>
  );
}
