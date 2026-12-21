import { Slide01 } from "./Slide01";
import { Slide02 } from "./Slide02";
import { Slide03 } from "./Slide03";
import { Slide04 } from "./Slide04";
import { Slide05 } from "./Slide05";
import { Slide06a } from "./Slide06a";
import { Slide06b } from "./Slide06b";
import { Slide07 } from "./Slide07";
import { Slide10 } from "./Slide10";
import { Slide11 } from "./Slide11";
import { Slide13 } from "./Slide13";
import { Slide16 } from "./Slide16";
import { Slide17 } from "./Slide17";
import { Slide17b } from "./Slide17b";
import { Slide18 } from "./Slide18";
import { SlideDia1 } from "./SlideDia1";
import { SlideDia2 } from "./SlideDia2";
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
 * Las 33 láminas EN ORDEN (la posición acá ES el índice de cada lámina:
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
  SlideDia1, // 05 · Storytelling — imagen 1
  SlideDia2, // 06 · Storytelling — imagen 2
  Slide05, // 07 · La marca — calma en el caos
  Slide06a, // 08 · La marca — nombre e isotipo (campo vivo)
  Slide06b, // 09 · La marca — tipografía y color (campo vivo)
  Slide07, // 10 · Landing — la página
  Slide10, // 11 · Monetización — planes
  Slide11, // 12 · Monetización — viabilidad
  Slide18, // 13 · Funcionalidades y la app — «Para eso está Ynara» y el QR
  Slide13, // 14 · Funcionalidades y la app — la demo
  Slide17, // 15 · Funcionalidades y la app — lo que prometimos, hecho
  Slide17b, // 16 · Funcionalidades y la app — y además
  SlideLanzPiezas, // 17 · Lanzamiento — piezas físicas (señalética · afiche · roll-up)
  SlideLanzFolleteria, // 18 · Lanzamiento — folletería
  SlideLanzStand, // 19 · Lanzamiento — el stand
  SlideLanzEquipo, // 20 · Lanzamiento — el equipo acreditado
  SlideLanzEscenario, // 21 · Lanzamiento — el escenario
  SlideObjetos2, // 22 · Promoción — merch: remera (+ lapicera)
  SlideObjetos3, // 23 · Promoción — merch: buzo (+ tote)
  Slide16, // 24 · Promoción — resto de objetos (3 renders)
  SlideRedesAnsiedad, // 25 · Promoción — redes: post «Ansiedad de pestaña» (1/5)
  SlideRedesAtencion, // 26 · Promoción — redes: post «Atención fragmentada» (2/5)
  SlideRedesTareas, // 27 · Promoción — redes: post lista de tareas (3/5)
  SlideRedesTweet, // 28 · Promoción — redes: post formato tweet (4/5)
  SlideRedesHistoria, // 29 · Promoción — redes: historia, formato vertical (5/5)
  SlideViaCartelCalle, // 30 · Promoción — vía pública: cartel de calle (1/3)
  SlideViaParadaColectivo, // 31 · Promoción — vía pública: parada de colectivo (2/3)
  SlideViaAfichePerdida, // 32 · Promoción — vía pública: afiche «Perdida» (3/3)
  SlideGracias, // 33 · Cierre — gracias (logo grande + nombres)
] as const;
