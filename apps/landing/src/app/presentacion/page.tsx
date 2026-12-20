import { Deck } from "@/components/deck/Deck";
import { SLIDES } from "@/components/deck/slides";

/**
 * /presentacion — la presentación institucional de lanzamiento, puesta al día
 * para la tesis (las láminas y su orden salen de `SLIDES`). El chrome de la landing (Lenis, nav) se auto-suprime
 * en esta ruta (ver useDeckRoute); el deck monta su propio campo y navega por
 * teclado.
 */
export default function PresentacionPage() {
  return (
    <Deck>
      {SLIDES.map((SlideComponent, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: orden fijo de las láminas
        <SlideComponent key={i} index={i} />
      ))}
    </Deck>
  );
}
