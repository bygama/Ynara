import { Slide01 } from "./Slide01";
import { Slide02 } from "./Slide02";
import { Slide03 } from "./Slide03";
import { Slide04 } from "./Slide04";
import { Slide05 } from "./Slide05";
import { Slide06a } from "./Slide06a";
import { Slide06b } from "./Slide06b";
import { Slide07 } from "./Slide07";
import { Slide11 } from "./Slide11";
import { Slide16 } from "./Slide16";
import { Slide17 } from "./Slide17";
import { Slide17b } from "./Slide17b";
import { SlideLanzDonde, SlidePromoDonde } from "./SlideDonde";
import { SlideGracias } from "./SlideGracias";
import { SlideLanzEquipo } from "./SlideLanzEquipo";
import { SlideLanzEscenario } from "./SlideLanzEscenario";
import { SlideLanzFolleteria } from "./SlideLanzFolleteria";
import { SlideLanzPiezas } from "./SlideLanzPiezas";
import { SlideLanzStand } from "./SlideLanzStand";
import { SlideObjetos2 } from "./SlideObjetos2";
import { SlideObjetos3 } from "./SlideObjetos3";
import { SlideRedesAnsiedad } from "./SlideRedesAnsiedad";
import { SlideRedesAtencion } from "./SlideRedesAtencion";
import { SlideRedesHistoria } from "./SlideRedesHistoria";
import { SlideRedesTareas } from "./SlideRedesTareas";
import { SlideRedesTweet } from "./SlideRedesTweet";
import { SlideViaAfichePerdida } from "./SlideViaAfichePerdida";
import { SlideViaCartelCalle } from "./SlideViaCartelCalle";
import { SlideViaParadaColectivo } from "./SlideViaParadaColectivo";

/**
 * Las 30 láminas EN ORDEN (la posición acá ES el índice de cada lámina:
 * la página pasa `index={i}` y cada lámina lee su meta de DECK_SLIDES[i]).
 * Para reordenar/insertar, tocá solo este array y DECK_SLIDES — nada más.
 *
 * Slide08 ("tres pilares") y Slide09 ("la app") se sacaron del deck a pedido
 * de Mateo — quedan sus archivos borrados, no solo fuera de este array.
 */
export const SLIDES = [
  Slide01, // 01 · Presentación — portada
  Slide02, // 02 · Qué es Ynara — los tres pilares
  Slide04, // 03 · Problema — ocho apps
  Slide03, // 04 · Storytelling — un día
  Slide05, // 05 · La marca — calma en el caos
  Slide06a, // 06 · La marca — nombre e isotipo (campo vivo)
  Slide06b, // 07 · La marca — tipografía y color (campo vivo)
  Slide07, // 08 · Landing — la página
  Slide17, // 09 · Funcionalidades y la app — lo que prometimos, hecho
  Slide17b, // 10 · Funcionalidades y la app — y además
  Slide11, // 11 · Monetización — viabilidad
  SlideLanzDonde, // 12 · Lanzamiento — dónde: Nerdearla, el Konex y el recorrido
  SlideLanzPiezas, // 13 · Lanzamiento — piezas físicas (señalética · afiche · roll-up)
  SlideLanzFolleteria, // 14 · Lanzamiento — folletería
  SlideLanzStand, // 15 · Lanzamiento — el stand
  SlideLanzEquipo, // 16 · Lanzamiento — el equipo acreditado
  SlideObjetos2, // 17 · Lanzamiento — merch: remera (+ lapicera)
  SlideObjetos3, // 18 · Lanzamiento — merch: buzo (+ tote)
  Slide16, // 19 · Lanzamiento — resto de objetos (3 renders)
  SlideLanzEscenario, // 20 · Lanzamiento — el escenario
  SlidePromoDonde, // 21 · Promoción — dónde: en redes y en la calle
  SlideRedesAnsiedad, // 22 · Promoción — redes: post «Ansiedad de pestaña» (1/5)
  SlideRedesAtencion, // 23 · Promoción — redes: post «Atención fragmentada» (2/5)
  SlideRedesTareas, // 24 · Promoción — redes: post lista de tareas (3/5)
  SlideRedesTweet, // 25 · Promoción — redes: post formato tweet (4/5)
  SlideRedesHistoria, // 26 · Promoción — redes: historia, formato vertical (5/5)
  SlideViaCartelCalle, // 27 · Promoción — vía pública: cartel de calle (1/3)
  SlideViaParadaColectivo, // 28 · Promoción — vía pública: parada de colectivo (2/3)
  SlideViaAfichePerdida, // 29 · Promoción — vía pública: afiche «Perdida» (3/3)
  SlideGracias, // 30 · Cierre — gracias (logo grande + nombres)
] as const;
