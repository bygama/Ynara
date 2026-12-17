# docs/brand/logos — el logo de Ynara

Estos nueve SVG son **la fuente** del logo. Cada app los usa tal cual, a
través de su componente (`YnaraMark` y `YnaraWordmark` en `apps/web` y
`apps/admin`; `YnaraMark` y `YnaraLockup` en `apps/landing`), y los tests de
la web y del panel comparan la geometría de esos componentes con estos
archivos. Si el logo cambia, cambia acá primero.

| Archivo | Qué es | Fondo |
|---|---|---|
| `ynara-isotipo-color.svg` | El isotipo solo, a color (diamante violeta, forma azul con relieve) | Marfil, blanco o neutros claros |
| `ynara-isotipo-noche.svg` | El isotipo en Noche `#242C3F`, plano | Claros, cuando se quiere en una tinta |
| `ynara-isotipo-marfil.svg` | El isotipo en Marfil `#F3F0EA`, plano | Noche y superficies de marca |
| `ynara-logo-horizontal-color.svg` | Isotipo a color + «Ynara» en Noche | Marfil, blanco o neutros claros |
| `ynara-logo-horizontal-noche.svg` | Isotipo y nombre en Noche | Claros, en una tinta |
| `ynara-logo-horizontal-marfil.svg` | Isotipo y nombre en Marfil | Noche y superficies de marca |
| `ynara-logo-vertical-color.svg` | Isotipo arriba, nombre centrado abajo, a color | Marfil, blanco o neutros claros |
| `ynara-logo-vertical-noche.svg` | Vertical en Noche | Claros, en una tinta |
| `ynara-logo-vertical-marfil.svg` | Vertical en Marfil | Noche y superficies de marca |

El de color nunca va sobre Noche: ahí va el marfil (`DESIGN.md` §11.1).

## Cómo está armado

- **El isotipo** es la geometría oficial, la misma de `YnaraMark`. El viewBox
  de cada archivo está recortado a la tinta.
- **Los colores del isotipo a color** son los del artwork (`#8265A3` al
  `#692D87` en el diamante, `#305BA6` al `#242552` en la forma). Son el
  dibujo, no tokens: el azul de la interfaz sigue siendo `#2F5AA6`.
- **«Ynara»** está en Space Grotesk 600 **pasado a trazos**: es un dibujo, no
  texto, así no depende de que cargue la fuente. Las coordenadas van con dos
  decimales.
- **Base compartida.** La línea de base de «Ynara» es el pie de la «Y» del
  isotipo (y = 914.01 en el espacio del isotipo). Nunca se centra el nombre
  a lo alto del símbolo.
- **Separación.** Entre el isotipo y el nombre hay un tronco de aire: el ancho
  del tronco de la «Y» (157.86 unidades). En el vertical, la misma distancia
  separa el pie del isotipo de la parte de arriba del nombre.

## Lo que no se hace

Nadie arma el lockup a mano: nada de isotipo + `<span>Ynara</span>` en flex,
ni otro peso, otro espaciado o el nombre en texto vivo. En la interfaz van dos
tamaños: 23 px de alto en el cromo (el nombre queda en 16 px) y 29 px en el
póster de bienvenida y el login (20 px); en una fila con texto, la fila alinea
por la base (`align-items: baseline`), no al centro. Si hace falta el
lockup, se usa el componente; si hace falta un tamaño o una variante que no
está, se agrega desde estos archivos.
