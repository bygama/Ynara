# Sistema de Diseño de Ynara

Este archivo es la **fuente de verdad del sistema visual de Ynara**. El código se
actualiza para matchear este doc, no al revés — los tokens reales viven en
[`apps/web/src/app/globals.css`](./apps/web/src/app/globals.css) y este doc es la
especificación legible que ese CSS debe implementar. Si hay divergencia, se
corrige el código.

> **Aprobación**: los cambios a este archivo y al sistema visual se aprueban por
> el equipo (@MateoGs013, @bygama,
> @querques20). Todo cambio entra por **PR** (rama → commits atómicos →
> `ynara-doctor` exit 0 → review → rebase merge), nunca por push directo a `main`.

> **Estado — v6 (2026-12), la identidad completa.** v6 conserva la base de v5
> (tres tamaños de texto, dos pesos, escala 4·8·16·24·40·64, estructura de
> aplicación, una sola cosa que se mueve por estado) y suma lo que resolvió la
> demo de diciembre en [`docs/prototypes/demo/`](./docs/prototypes/demo/): las
> superficies de marca con gradiente y contraste AA medido, las texturas de la
> guía (ondas, trama, red), el tinte por modo, el marco de paneles en
> escritorio, los resortes, la pila y el abanico. El tema por defecto pasa a ser
> **Marfil**. Las secciones de primer nivel conservan la numeración de v5; lo
> nuevo entra como subsecciones, y las subsecciones sí cambian. Las reglas operativas están en la skill
> [`ynara-interfaz`](./.claude/skills/ynara-interfaz/SKILL.md); si esa skill y
> este doc divergen, **gana este doc**. Los deltas respecto a v5 están en el
> **§14**.

---

## 1. Esencia de marca

> **"Tecnología que se siente como pensar."** Ynara no es una IA ruidosa: es una
> **compañía cognitiva diaria**. Su universo visual es **claro, editorial y
> sereno** — «calma con alma», lo opuesto al cliché tecnológico (negro, neón,
> tablero lleno).

Tres ideas gobiernan el sistema:

| Idea | Forma | Significado |
|---|---|---|
| **Memoria** | Nodos y puntos de luz | Cada idea/recuerdo capturado. La unidad mínima. |
| **Conexión** | Vínculos e hilos | El tejido que une un pensamiento con el siguiente. |
| **Presencia** | El diamante | Donde está Ynara. El acento que ordena. |

Los **elementos propios** de la guía son los únicos adornos permitidos: el
diamante, el nodo, el vínculo y la bifurcación (la Y), y las texturas que salen
de ellos (§9.4): la red de memoria, la trama «Continuidad», el campo de nodos y
el territorio (ondas con nodos y destellos).

**La identidad se usa entera, pero en pocos lugares.** v5 era prolija y muda: la
marca casi no aparecía. v6 la pone en momentos nombrados (§8.1) — la carta de
adelante de la pila, «Lo próximo», la voz, Memoria, la bienvenida — y deja el
camino diario en calma. Un momento de marca por pantalla, no una pantalla de
marca. El cromo del marco (la insignia, el marcador del riel, el chip primario
del rincón, la carta de adelante de la pila) lleva la marca siempre y no cuenta
como momento.

Lo que la UI **no es**: infantil, recargada, ruidosa, "Material Design
genérico", ni el look "AI/SaaS template" (gradiente en cada botón, glassmorphism
porque sí, emojis como íconos, todo centrado).

Para el ADN conceptual ver [`IDENTITY.md`](./IDENTITY.md); para la voz,
[`docs/product/TONE-OF-VOICE.md`](./docs/product/TONE-OF-VOICE.md). La voz en
la interfaz: rioplatense, voseo, frases cortas, sin tics de chatbot, sin
emojis, sin meta-relato. «Listo, agendado mañana 19 hs.» Los vacíos invitan a
actuar.

---

## 2. Color

Identidad cromática: familia **azul → violeta** sobre dos temas, **Marfil**
(claro) y **Noche** (oscuro). Nunca blanco puro de lienzo, nunca negro puro
(única excepción: el fondo liso de la voz en Marfil, `--surface`, para que la
esfera sea lo único con color, §8). No existen en la marca: ámbar, verde, jade.

### 2.1 Tema dual

El tema por defecto es **Marfil** en la web (decisión del 12/12/2026 para la
entrega; reemplaza el «Noche por defecto» de v5). Noche es co-protagonista y la
elección es de la persona: Marfil, Noche o seguir al sistema. El tema se aplica
por clase en `<html>` (`html.theme-dark`). El cambio de tema no se anima más
allá de un fundido de pantalla (§6).

**Superficies:**

| Rol | Marfil | Noche (`html.theme-dark`) |
|---|---|---|
| Lienzo (body, panel) | `#FAF9F5` | `#242C3F` |
| Superficie (cards, hojas, inputs) | `#FFFFFF` | `#2B3346` |
| Suave (pills, zonas alternas) | `#F3F0EA` | `#313A52` |
| Noche profunda (Memoria, §9.5) | `#1D2335` | `#141A29` |

**Tinta:**

| Rol | Marfil | Noche |
|---|---|---|
| Títulos | `#1B2233` | `#FFFFFF` |
| Texto | `#242C3F` | `#F3F0EA` |
| Secundario | `rgb(36 44 63 / .70)` | `rgb(243 240 234 / .72)` |
| Terciario (solo decoración/íconos `aria-hidden`) | `rgb(36 44 63 / .45)` | `rgb(243 240 234 / .46)` |
| Desactivado | `rgb(36 44 63 / .18)` | `rgb(243 240 234 / .18)` |
| Filete | `rgb(36 44 63 / .12)` | `rgb(243 240 234 / .10)` |
| Filete marcado | `rgb(36 44 63 / .22)` | `rgb(243 240 234 / .18)` |

Jerarquía: de-enfatizar **bajando contraste** (secundario), no agrisando con un
gris ajeno a la marca. Todo texto real usa como mínimo el nivel secundario; el
terciario no alcanza AA (§2.8) y queda solo para decoración.

### 2.2 Un solo acento

**Azul `#2F5AA6`** (hover `#26498A`, press `#1F3C75`): acciones, foco y
enlaces. El botón principal es **plano**: el gradiente es de las superficies de
marca, no de los botones. En Noche, el azul como **texto** se aclara a
`#A9B9E6` (`--accent-text`): el azul plano sobre Noche da 2,08:1 y no lee.

### 2.3 Paleta oficial de la guía

Fuente única para el logo, las texturas y los gradientes:

| Token | Nombre | Hex |
|---|---|---|
| `--c-azul` | Azul | `#2F5AA6` |
| `--c-indigo` | Índigo | `#434A82` |
| `--c-azul-violaceo` | Azul violáceo | `#5C6FB3` |
| `--c-violeta` | Violeta | `#8165A3` |
| `--c-celeste` | Celeste | `#6E92CC` |
| `--c-lavanda` | Lavanda | `#8B9AD0` |
| `--c-lavanda-oscuro` | Lavanda oscuro | `#565F81` |
| `--c-profundo` | Profundo (fondo del isotipo) | `#242552` |
| — | Noche · Marfil | `#242C3F` · `#F3F0EA` |

### 2.4 Modos: un color, dos trabajos distintos

Cada modo tiene **un color de marca** que aparece de dos formas, y no se
mezclan:

| Modo | Color de modo `--m-*` Marfil | `--m-*` Noche (aclarado) | Tinte `--tint-*` (fijo en los dos temas) |
|---|---|---|---|
| Productividad | `#2F5AA6` | `#7D9FD6` | `#2F5AA6` |
| Estudio | `#434A82` | `#8B9AD0` | `#434A82` |
| Bienestar | `#8165A3` | `#B29ACB` | `#6E5893` |
| Vida | `#5C6FB3` | `#95A3D6` | `#5160A0` |
| Memoria | `#565F81` | `#A3ABC7` | `#565F81` |

- **Color de modo (`--m-*` → `--mode-vis`)**: pinta el **diamante y los nodos**
  y nada más. En Noche se aclara para leerse sobre el lienzo
  (`--mode-vis` = el `--m-*` de Noche mezclado 50 % con blanco). **Nunca lleva
  texto blanco encima**: en Noche, blanco sobre `--m-*` da entre 2,28 y 2,75:1,
  y sobre `--mode-vis`, entre 1,46 y 1,59.
- **Tinte (`--tint`)**: el color de las **superficies de marca** y de los
  acentos de la charla (§2.5). Es fijo en los dos temas y siempre lleva blanco
  AA encima. Bienestar y vida van más hondos que su color de modo: con blanco
  pleno ya pasaban (4,86 y 4,79), pero el secundario `--on-brand-soft` no.
  `--tint` está registrado con `@property` como `<color>`, así que al cambiar
  de modo hace un fundido (`--d-smooth`, `--ease-out`).

Los colores con significado por pantalla siguen siendo **tres**: tinta + azul +
el color del modo activo (diamante, nodos y tinte son el mismo modo).

### 2.5 Dónde va el tinte del modo

Sí: superficie de marca (§9.3), carta de adelante de la pila, chip primario o
presionado del rincón, marcador activo del riel, día elegido en la tira de la
Agenda, hoy en las grillas de Semana y Mes, los bloques de evento de esas
grillas (el `--tint-<modo>` mezclado con `--surface`: 14 % en Marfil, 42 % en
Noche; lo que ya pasó, 6 % / 16 %; texto en `--ink`, AA medido ≥ 4,99:1), botón de enviar del chat, ícono de las tarjetas de acción, burbuja
propia del chat (tinte al 12 % sobre suave), la segunda carta de la pila (10 %;
la tercera queda en suave), las cartas de atrás del abanico (del 9 % en el
escalón al 60 % en el abanico clásico, donde no llevan texto), la trama de la
Agenda (7 %), la esquina encendida de Memoria (§2.8).

No: el botón principal común (es azul plano), cabeceras, fondos de pantalla
enteros, bordes de color, texto en tinte. Única excepción al texto en tinte: el
botón principal invertido dentro de la superficie de marca (fondo blanco, texto
`--tint`, §9.3).

### 2.6 Gradientes

v5 limitaba el degradado al fondo vivo, el logo y el halo del diamante. v6 lo
abre **a una lista cerrada**; todo lo que no está en la lista sigue plano:

| Token | Valor | Dónde |
|---|---|---|
| `--grad-brand` | `linear-gradient(135deg, var(--tint) 0%, color-mix(in srgb, var(--tint) 62%, var(--c-profundo)) 100%)` | Superficie de marca, carta de adelante de la pila, chip primario/presionado, marcador del riel, ícono de acción del chat, filete de 3 px de la paleta, la esfera de la voz (solo la esfera: el fondo de la voz es liso) |
| `--grad-isotipo` | `linear-gradient(140deg, var(--c-azul) 15%, var(--c-violeta) 100%)` | La insignia del isotipo en el riel y el logo |
| `--grad-noche` | `radial-gradient(120% 90% at 85% 10%, rgb(92 111 179 / .32), transparent 60%), radial-gradient(90% 80% at 10% 100%, rgb(129 101 163 / .26), transparent 60%), #1D2335` | El panel de Memoria en escritorio, la banda de la red en móvil, la portada de la hoja de un recuerdo (§7.7.3), la bienvenida en Noche |
| (halo) | `radial-gradient(closest-side, color-mix(in srgb, var(--mode-vis) 30%, transparent), transparent)` | El halo del diamante |
| (velo) | ver §4.6 | El velo bajo los campos flotantes |
| (abanico) | `linear-gradient(150deg, color-mix(in srgb, var(--tint) calc(18% + k × 14%), var(--soft)), color-mix(in srgb, var(--tint) calc(8% + k × 12%), var(--soft)))` | Las cartas de atrás del abanico clásico (sin texto). En el escalón y en la lista son planas |

Más el fondo vivo (§9.2) y las texturas (§9.4), que son SVG de la guía.
Prohibido: texto en degradado, bordes en degradado, degradado en el botón
principal común, degradado como decoración de una fila o una tarjeta cualquiera.

### 2.7 Estados y utilitarios

Error `#B03226` (Noche: `#FF8F8F`) · Overlay `rgb(36 44 63 / .40)` (Noche:
`rgb(15 19 30 / .55)`) · Sobre la superficie de marca: `--on-brand` `#FFFFFF`,
`--on-brand-soft` `rgb(255 255 255 / .85)`, `--on-brand-rule`
`rgb(255 255 255 / .22)`.

### 2.8 Contraste medido

WCAG 2.1 **AA** mínimo: 4,5:1 para texto, 3:1 para texto grande, íconos y
contornos de foco. Cualquier color que lleve texto encima se verifica contra
ese texto, y sobre un gradiente se mide contra su **peor punto** (en
`--grad-brand` es el inicio, el tinte puro: el final es más oscuro). Ratios
calculados con la fórmula de luminancia relativa de WCAG sobre los hex reales;
las mezclas con `color-mix` y las transparencias, compuestas en sRGB.

**Marfil**

| Texto | Lienzo `#FAF9F5` | Superficie `#FFFFFF` | Suave `#F3F0EA` | Canal `#EBE7DF` |
|---|---|---|---|---|
| Títulos `#1B2233` | 15,06 | 15,87 | 13,95 | 12,87 |
| Texto `#242C3F` | 13,23 | 13,93 | 12,25 | 11,30 |
| Secundario (.70) | 5,16 | 5,32 | 4,99 | 4,80 |
| Terciario (.45) — solo decoración | 2,58 ✗ | 2,62 ✗ | 2,54 ✗ | 2,50 ✗ |
| Azul `#2F5AA6` como texto | 6,36 | 6,70 | 5,89 | 5,43 |
| Error `#B03226` | 5,99 | 6,31 | 5,54 | 5,11 |

**Noche** (las columnas de Noche profunda son el color plano, sin niebla ni
tinte: Memoria se mide aparte, más abajo)

| Texto | Lienzo `#242C3F` | Superficie `#2B3346` | Suave `#313A52` | Profunda `#1D2335` | Profunda `#141A29` |
|---|---|---|---|---|---|
| Títulos `#FFFFFF` | 13,93 | 12,61 | 11,30 | 15,62 | 17,36 |
| Texto `#F3F0EA` | 12,25 | 11,09 | 9,94 | 13,74 | 15,26 |
| Secundario (.72) | 7,11 | 6,58 | 6,03 | 7,79 | 8,39 |
| Terciario (.46) — solo decoración | 3,83 ✗ | 3,65 ✗ | 3,45 ✗ | 4,02 ✗ | 4,17 ✗ |
| Azul de texto `#A9B9E6` | 7,15 | 6,47 | 5,80 | 8,01 | 8,90 |
| Azul plano `#2F5AA6` como texto | 2,08 ✗ | 1,88 ✗ | 1,69 ✗ | — | — |
| Error `#FF8F8F` | 6,36 | 5,75 | 5,16 | — | — |

**Superficie de marca** (blanco sobre el peor punto de `--grad-brand`, en los
dos temas):

| Modo (tinte) | Blanco | Blanco .85 (`--on-brand-soft`) | Blanco en el final del gradiente |
|---|---|---|---|
| Productividad `#2F5AA6` | 6,70 | 5,35 | 9,04 |
| Estudio `#434A82` | 8,27 | 6,52 | 10,28 |
| Bienestar `#6E5893` | 6,03 | 4,89 | 8,43 |
| Vida `#5160A0` | 5,95 | 4,82 | 8,33 |
| Memoria `#565F81` | 6,27 | 5,08 | 8,67 |

Botón principal: blanco sobre `#2F5AA6` 6,70 (hover `#26498A`: 8,74). Dentro de
la superficie de marca el botón principal se invierte (fondo blanco, texto en
`--tint`): mismo ratio que la columna «Blanco». Insignia del isotipo: blanco
sobre el violeta del final de `--grad-isotipo` 4,86 (ícono, pide 3:1).

**Mezclas con el tinte** (rango entre los cinco modos):

| Dónde | Marfil | Noche |
|---|---|---|
| Burbuja propia del chat (tinte 12 % sobre suave), texto | 10,22–10,49 | 9,17–9,58 |
| Segunda carta de la pila (tinte 10 %), título / secundario | 11,97–12,28 / 4,60–4,69 | 10,59–10,91 / 5,72–5,87 |
| Abanico escalonado, carta más atrás (tinte 27 %), título | 9,08–9,65 | 9,53–10,44 |
| Abanico escalonado, subtítulo en `--ink` (tinte 9 / 18 / 27 %) | ≥ 10,70 / ≥ 9,27 / ≥ 7,97 | — |
| Trama de la Agenda (tinte 7 % sobre lienzo), secundario | 4,92–4,96 | — |

**Memoria sobre Noche profunda**, en el pico de la esquina encendida (el peor
punto: el degradado radial se apaga hacia afuera). En Marfil la esquina cae
sobre la niebla azul de `--grad-noche`; en el marco, la tarjeta del recuerdo
suma una capa blanca de .05.

| Capas (como en la demo) | Azul de texto `#A9B9E6` | Secundario (.74) | Texto `#F3F0EA` |
|---|---|---|---|
| Solo la niebla, sin tinte | 5,63 | 6,11 | — |
| Marfil, panel: niebla + tinte 50 % | 4,12–4,91 ✗ | ≥ 4,72 | ≥ 7,06 |
| Marfil, panel + tarjeta (.05) | 3,60–4,28 ✗ | ≥ 4,21 ✗ | ≥ 6,18 |
| Marfil, banda móvil: niebla + tinte 55 % | 4,02–4,84 ✗ | ≥ 4,61 | ≥ 6,89 |
| Noche, panel: tinte 65 % sobre `#141A29` | 4,52–5,65 | ≥ 5,08 | ≥ 7,76 |
| Noche, panel + tarjeta (.05) | 3,94–4,87 ✗ | ≥ 4,56 | ≥ 6,75 |
| Noche, banda móvil: tinte 70 % | 4,29–5,40 ✗ | ≥ 4,87 | ≥ 7,36 |

**Límites que la demo no cumple** (el valor de la demo falla; la regla v6 es
la que vale para la app):

| Caso | Demo | Medido | Regla v6 |
|---|---|---|---|
| Campo sobre la superficie de marca (histórico: la voz ya no es superficie de marca): capa blanca `.14`, placeholder blanco .85 | texto 4,38 (vida) – 5,71; placeholder 3,65 – 4,67 | ✗ el texto en vida y bienestar; el placeholder en 4 de los 5 modos (solo estudio pasa) | Capa blanca **≤ .10** y placeholder en `--on-brand` pleno: peor caso 4,75 para los dos |
| Subtítulo del abanico escalonado en `--ink-soft` sobre el tinte al 18 % y 27 % (Marfil) | 4,30–4,42 y 3,99–4,14 | ✗ | En el escalón el subtítulo va en `--ink` (≥ 7,97) |
| Ondas `.waves-luz` debajo de texto (blanco .6 × opacidad .55 × alfa del SVG). Calculado con el alfa de los stops del SVG, sin solapes ni medición en píxel | cintas (alfa ≤ .37, capa ≈ .12): blanco 4,56–5,97, blanco .85 3,80–4,84; destellos (alfa ≤ .95, capa ≈ .31): blanco 3,08–3,72 | ✗ con texto secundario sobre cintas y con cualquier texto sobre destellos | **Ninguna onda pasa por debajo del texto**: las ondas van del lado opuesto al texto, con la máscara que las desvanece hacia él. Para blanco pleno la capa no pasa de .12 (vida); para `--on-brand-soft`, de .03 |
| Esquina encendida de Memoria con texto encima (tabla de arriba) | tinte 50–70 %, tarjeta con capa blanca .05 | ✗ el azul de texto en casi todos los casos; el secundario con la tarjeta en Marfil | Ni el azul de texto ni el secundario se apoyan en el pico de la esquina; si algo de texto cae ahí, el tinte no pasa del **35 % en Marfil** (azul de texto 4,54 sobre la niebla) ni del **55 % en Noche** (5,13), y sin capa blanca encima. Se confirma midiendo en píxel en la pantalla real |
| Error `#C0392B` (el de la demo) sobre el canal | 4,41 | ✗ | Se queda `#B03226` (5,11 sobre el canal) |

**Nunca**: texto blanco sobre `--m-*` en Noche (2,28–2,75) ni sobre
`--mode-vis` en Noche (1,46–1,59),
azul plano como texto en Noche (1,69–2,08), terciario en texto real.

Las ondas, la trama y la red se miden en píxel en la auditoría de la app
(`axe` no ve gradientes ni pseudo-elementos): un número de 1,0–1,14:1 sobre una
superficie de marca en un reporte automático es un artefacto, no una falla.

---

## 3. Tipografía

Dos familias, y nada más:

| Familia | Para | Peso |
|---|---|---|
| **Space Grotesk** | Títulos y marca | 600 |
| **DM Sans** | Todo lo demás | 400 y 600 |

**Tres tamaños por pantalla** (las hojas, la voz y los títulos de cartas suman
uno):

| Token | Valor | Uso |
|---|---|---|
| `--fs-title` | `clamp(2rem, 1.6rem + 2vw, 2.5rem)` | El título de la pantalla; la cuenta regresiva de «Lo próximo» |
| `--fs-body` | `1rem` | Texto |
| `--fs-small` | `0.875rem` | Metadatos, un dato por fila, chips |
| `--fs-sub` | `1.25rem` | Títulos de hoja, la frase de la voz, el título de la carta de adelante de la pila |

Reglas duras:

- **Jamás Space Grotesk en texto corrido.** Va en títulos, en el título del
  rincón y del abanico (a `--fs-body`) y en el de las cartas.
- **Dos pesos**: 400 y 600. Sin medium, sin bold extra, sin cambiar el peso en
  hover (salta el layout).
- La única letra por debajo de `--fs-small` es la de las pestañas de la barra
  inferior (11 px).
- Sin tamaños arbitrarios (`text-[N]`): todo sale de la escala. La única excepción es el titular del póster de la bienvenida (`clamp(2.5rem, 1.8rem + 3vw, 4rem)` en el celular; en el marco, `min(var(--fs-title), 2.5rem)`, como los títulos de los pasos en la columna medida), que es una pieza de marca.
- Títulos con `text-wrap: balance`, texto con `pretty`, cifras que cambian con
  `tabular-nums`. Comillas curvas, `…` real y espacio duro entre número y
  unidad.
- Nada de rótulos en mayúsculas espaciadas, ni rótulo chico arriba del título
  que repita la navegación: el dato va **debajo**, como bajada (solo si aporta,
  como la fecha).
- El tamaño base lo elige la persona: `html.text-sm` 15px · `text-md` 16px ·
  `text-lg` 18px.

---

## 4. Espacio, medida y profundidad

### 4.1 Espacio y medida

**Escala de espacios: 4 · 8 · 16 · 24 · 40 · 64. Nada intermedio.**

| Token | Valor |
|---|---|
| `--s1`…`--s6` | `4 · 8 · 16 · 24 · 40 · 64 px` |
| `--col` | **560 px** — la columna de contenido en móvil y en el marco angosto, 45–70 caracteres por línea |
| `--col-chat` | **768 px** (880 px desde 1600 px) — la columna de lectura del chat en el marco (§7.5) |
| `--measure-prose` | **62ch** — el ancho máximo de la prosa de una respuesta del chat, dentro de `--col-chat` |
| `--top-h` | `56px` — la cabecera (móvil) |
| `--bar-h` | `64px` — la barra inferior (móvil) |
| `--dock-h` | `52px` — el campo global y el compositor |

Las medidas del marco (canal de 14 px, aire de la muesca) son tokens propios
(§7.4): son medidas de estructura, no de ritmo.

- Spacing no uniforme: más aire entre grupos distintos que entre elementos del
  mismo grupo. El espacio sobre un título es mayor que el que tiene debajo.
- Los **filetes** van solo entre filas de una misma lista; los bloques se
  separan con aire.

### 4.2 Radios por nivel

v5 tenía uno solo; el marco y las superficies de marca piden su propio nivel:

| Token | Valor | Para |
|---|---|---|
| `--r` | `12px` | Inputs, filas con fondo, ítems de lista en el abanico angosto |
| — | `20px` | Cartas del abanico, modales, hojas que suben (borde de arriba) |
| `--r-brand` | `24px` | Superficie de marca, cartas de la pila |
| `--panel-r` | `28px` | Paneles del marco, rincón, abanico, paleta |
| `--frame-r` | `36px` | El dispositivo (marco) y la píldora del riel |
| `--r-pill` | `999px` | Botones, chips, campo global |

Excepciones con nombre, fuera de la escala (no se suman otras): la barra
inferior en móvil, 22 px; la burbuja propia del chat, `18px 18px 4px 18px` (la
punta hacia la persona); el marcador de la pestaña (`.tab-ind`) y la insignia
del póster en Vos (`.tu-badge`), 16 px.

Radios anidados concéntricos: externo = interno + relleno.

### 4.3 Elevación en capas

Elevación declarada **una sola vez**: sombra en capas **o** borde, nunca los
dos («tarjeta fantasma»). Cada nivel trae su filete de 0,5 px, así que lo
elevado no suma `border`:

| Token | Para |
|---|---|
| `--elev-1` | Paneles chicos (rincón, abanico, píldora del riel, búsqueda) |
| `--elev-2` | La barra, el campo global, el compositor, menús, cartas, superficies de marca |
| `--elev-3` | Hojas, avisos, modales, paleta |
| `--elev-focus` | El campo con foco: el filete pasa a `--accent-text` |

En Marfil: anillo de 0,5 px de tinta (.08 / .10 / .10) más sombras con
desplazamiento hacia abajo. En Noche: **luz arriba** (`inset 0 .5px 0` blanco
.08 / .10 / .12), anillo blanco y sombras negras más hondas; la separación viene
más del filete y la superficie que de la sombra.

### 4.4 Vidrio (solo funcional)

La barra inferior y la cabecera en móvil son de vidrio: `--glass`
(superficie al 72 %), `--glass-top` (lienzo al 80 %), `--glass-filter`
`blur(24px) saturate(180%)` y `--glass-light` (filete de luz arriba). Sin
`backdrop-filter`, caen a superficie plena. El vidrio existe para que lo que
pasa por debajo se lea como debajo; no es decoración de tarjetas.

### 4.5 Grano

Un grano de ruido fractal muy leve sobre el lienzo, fijo y estático
(`--grain-a`: .035 en Marfil, .05 en Noche, invertido en Noche). Es materia, no
textura visible.

### 4.6 El velo bajo los campos flotantes

Todo campo que flota sobre contenido que scrollea (el campo global, el
compositor del chat, la barra en móvil) lleva un **velo** al pie de su
contenedor (`.fade-floor`): lo que pasa por debajo se desenfoca y se desvanece,
sin línea dura.

- `backdrop-filter: blur(10px) saturate(140%)`.
- Fondo: el color del panel (`--floor-bg`, por defecto `--panel` o `--bg`) al
  88 % abajo, 55 % a la mitad y transparente arriba; máscara de negro al 45 % a
  transparente.
- Alto `--floor-h`: en el panel, `--dock-h` + 2 × `--s4` + `--s5`; en el chat,
  el alto del compositor + `--s5`; en móvil, `--bar-h` + el aire de la barra +
  `--s5`.
- El contenido tiene que poder scrollear hasta quedar entero por encima del
  campo (el relleno inferior del contenedor es ≥ `--floor-h`).
- Sobre un panel propio (Memoria en Noche profunda) el velo toma ese color.

---

## 5. Densidad: límites que se pueden contar

Antes de dar por terminada una pantalla, contar. Si se pasa, sacar, no achicar.

| Qué | Límite |
|---|---|
| Columna de contenido | una en móvil (560 px máx.); en el marco, `.duo` (principal + secundaria) o la columna ancha del chat (§7.5) |
| Tamaños de texto por pantalla | 3 (+ `--fs-sub` en hojas, voz y cartas) |
| Pesos | 2 (400 y 600) |
| Colores con significado | tinta + azul + color del modo |
| Acción principal | 1 por pantalla |
| Momentos de marca por pantalla | 1 (§8.1); el cromo del marco no cuenta |
| Bloques por pantalla sin scroll | 5 como mucho (el título cuenta) |
| Niveles de revelado | 2: lo frecuente a la vista, el resto en una hoja |
| Fila de lista | marca + título + un dato, y hasta dos botones discretos si se usan seguido. Lo demás va en la hoja |
| Bloque de grilla (Agenda) | nodo + título + hora; si no entra, el título solo. Lo demás va en la hoja |
| Cartas en la pila / en el abanico | 3 / 4 |
| Zona de toque | 44 px en móvil y en puntero grueso, 24 px mínimo en escritorio, sin huecos muertos |

Prohibido: índices 01/02, relojes y contadores decorativos, dos columnas de
**prosa** (la `.duo` pone dos bloques lado a lado, no un texto partido),
tarjetas dentro de tarjetas, texto de ayuda permanente (va en el vacío o en el
primer uso), un mismo dato dos veces en pantalla (con la columna derecha, lo que
está en la pila no se repite en el panel: `html.has-side`).

---

## 6. Movimiento

### 6.1 Un solo sistema: tres resortes y un ease-out

Nadie inventa curvas ni duraciones. Siempre de a pares, duración + curva:

| Par | Duración | Curva | Para |
|---|---|---|---|
| snappy | `--d-snappy` 250ms | `--spring-snappy` | Presión, toggles, avisos, menús |
| smooth | `--d-smooth` 450ms | `--spring-smooth` | Hojas, marcadores, la muesca, la pila, el abanico, el tinte |
| gentle | `--d-gentle` 600ms | `--spring-gentle` | Entradas de pantalla y titulares |
| pop | `--d-pop` 500ms | `--spring-pop` | **Solo** el círculo del tilde |
| fundido | `--d-fade` 200ms | `--ease-out` | Fundidos, entradas de lista, color de estado |
| salida | `--d-exit` 180ms | `--ease-out` | Salidas: siempre más cortas que la entrada |
| hover | `--d-fast` 150ms | `--ease-out` | Hover y color |

`--ease-out` = `cubic-bezier(.22, 1, .36, 1)`. Los resortes son `linear()`
muestreados de un resorte amortiguado; donde el navegador no tiene `linear()`
(`@supports`), caen a `--ease-out` (snappy, gentle, pop) y a
`cubic-bezier(.32, .72, 0, 1)` (smooth). Los valores:

```css
--spring-snappy: linear(0, 0.003 0.8%, 0.012 1.7%, 0.026 2.5%, 0.066 4.2%, 0.119 5.8%, 0.214 8.3%, 0.463 14.2%, 0.565 16.7%, 0.628 18.3%, 0.687 20%, 0.765 22.5%, 0.832 25%, 0.871 26.7%, 0.904 28.3%, 0.945 30.8%, 0.986 34.2%, 1.007 36.7%, 1.026 40%, 1.035 43.3%, 1.038 46.7%, 1.036 51.7%, 1.013 66.7%, 1.004 75.8%, 0.999 87.5%, 1);
--spring-smooth: linear(0, 0.008 1.7%, 0.031 3.3%, 0.064 5%, 0.105 6.7%, 0.178 9.2%, 0.418 16.7%, 0.518 20%, 0.61 23.3%, 0.689 26.7%, 0.757 30%, 0.814 33.3%, 0.861 36.7%, 0.898 40%, 0.933 44.2%, 0.959 48.3%, 0.98 53.3%, 0.994 59.2%, 1.002 65.8%, 1.005 73.3%, 1);
--spring-gentle: linear(0, 0.002 0.8%, 0.02 2.5%, 0.05 4.2%, 0.089 5.8%, 0.159 8.3%, 0.364 15%, 0.462 18.3%, 0.549 21.7%, 0.627 25%, 0.693 28.3%, 0.75 31.7%, 0.797 35%, 0.845 39.2%, 0.889 44.2%, 0.921 49.2%, 0.947 55%, 0.965 60.8%, 0.978 67.5%, 0.988 75.8%, 1);
--spring-pop: linear(0, 0.026 1.7%, 0.097 3.3%, 0.199 5%, 0.387 7.5%, 0.65 10.8%, 0.879 14.2%, 0.971 15.8%, 1.046 17.5%, 1.103 19.2%, 1.143 20.8%, 1.174 23.3%, 1.179 25%, 1.168 27.5%, 1.142 30%, 1.05 36.7%, 0.991 42.5%, 0.972 46.7%, 0.968 49.2%, 0.97 52.5%, 0.996 64.2%, 1.005 70.8%, 1);
```

Cuánto rebota cada uno (sale de esos puntos):

- **snappy**: se pasa un 3,8 % y vuelve. Es el «apretado» de un control.
- **smooth**: un 0,5 %, imperceptible.
- **gentle**: no se pasa; a la mitad de su duración ya llegó al 92 %, así que
  una entrada de 600 ms se lee como de 300.
- **pop**: se pasa un 18 %. Por eso es solo del tilde.

**Excepciones de la demo a normalizar al portar** (en la app no existen: se
pasan al par más cercano de la tabla): la curva `cubic-bezier(0.2, 0, 0, 1)` de
los íconos que cambian en el lugar y del botón de enviar; las duraciones sueltas
de 320 ms (el trazo del tilde), 400 ms (el color del diamante), 500 ms (el salto
de la pestaña al recibir el primer recuerdo) y 700 ms (el diamante que viaja a
Memoria); y el latido `ydia-beat` de 0,9 s del diamante hablando sin nivel.

`--stagger` = 35 ms: escalonado de una lista, hasta 6 elementos; del sexto en
adelante entran juntos. `--rise-y` = 8 px: el único «aparece desde abajo»
(`--rise`: fundido + 8 px con el resorte suave; `--fade-in`: solo fundido).

### 6.2 Reglas

- **Una sola cosa se mueve por estado.** En la voz manda una pieza por estado
  (el aura al escuchar, la marea al pensar, la esfera al hablar) y lo demás
  apenas acompaña (escala ≤ 1.04).
- **Solo `transform`, `opacity`, `scale`, `rotate`, `translate`**, más el
  fundido de `--tint`. Nunca `transition: all`, ni ancho, alto o posición. El
  color puede transicionar en 150 ms. `filter` y `backdrop-filter`, estáticos.
- **Lo que responde a la persona va con transición** (interrumpible). Las
  entradas únicas (`--rise`, `--fade-in`, la hoja que entra) y los estados del
  diamante pueden ir con keyframes.
- **Presión táctil**: todo control tocable baja a `scale(.97)` al apoyar y
  vuelve con snappy, vía la propiedad `scale` (no pisa el `transform` del
  control). Las filas anchas bajan a `.985`; el pendiente baja el círculo, no la
  fila. Nadie declara `:active { transform: scale() }`.
- **Respuesta en menos de 100 ms**: estado apretado al bajar el dedo, cambio
  optimista, deshacer en el aviso.
- **Cambiar de pantalla**: el marco, el riel, la barra y el campo no se
  reconstruyen ni se funden; solo entra el contenido (fundido escalonado de 35
  ms, la columna secundaria de la `.duo` dos pasos después). Las visitas
  siguientes a una sección entran con un solo fundido corto.
- **Continuidad**: cuando un elemento pasa de un lugar a otro (el nodo de un
  evento a su hoja, el diamante de la muesca a la voz), viaja con la View
  Transitions API y el par smooth; si no existe o hay menos movimiento, sin
  animar.
- **Lo de atrás se achica** cuando se abre una hoja: el panel (o el `main` en
  móvil) baja a `.985` (`.97` en angosto) con smooth.
- **Entradas** desde escala ≥ .96, con origen en lo que las disparó. Nunca
  desde 0. Los íconos que cambian en el lugar entran desde `.25` con fundido.
- **No se anima**: lo que se dispara con teclado, la paleta de comandos,
  lo que se usa decenas de veces por día. El cambio de tema es un fundido de
  pantalla y nada más.
- **En una lista** se anima solo lo que cambia de lugar, para que se entienda qué
  pasó: la fila que entra aparece, la que sale se desvanece y el resto se acomoda
  (`AnimatedList`, §7.7.11). Al abrir la pantalla, nada.
- **Loops**: solo el diamante (respira en reposo, gira pensando, late
  hablando) y, en la voz, la marea de la esfera (gira lenta, unos 14°/s, mientras piensa, con el diamante quieto adentro, y con el volumen de la respuesta mientras habla). Además, mientras se
  espera: la silueta de carga y la marca en el cierre de la bienvenida. Ningún otro
  elemento late, parpadea ni gira sin fin. Con menos movimiento, la marea
  queda quieta.
- **Nada de saltos de layout**: reservar el alto de lo que va a aparecer.
- Hover solo dentro de `@media (hover: hover) and (pointer: fine)`.
- **Menos movimiento** (`prefers-reduced-motion` y el ajuste de Vos): todo
  llega al estado final sin animar, incluidos `::backdrop`, las view
  transitions y el fundido del tinte; el filete del aviso no se consume; nada
  escala detrás de una hoja. El fondo vivo dibuja un solo frame.
- **El deleite se gasta en momentos raros**: la primera vez, guardar un
  recuerdo, abrir la voz, cerrar el último pendiente del día (un destello en el
  color del modo, 900 ms, sin confeti). El camino diario es silencioso.

---

## 7. Estructura de aplicación (no de sitio)

Ynara es una aplicación integral: escritorio y móvil se ven bien los dos, con
diferencias claras.

### 7.1 Cortes

| Corte | Qué cambia |
|---|---|
| **900 px** | Móvil ↔ marco de escritorio (`html.framed`) |
| **1006 px** | La `.duo` pasa a dos columnas |
| **1320 px** | Aparece la columna derecha (`html.has-side`): búsqueda, pila y abanico |

Más dos ajustes de medida (no de estructura):

- Entre 900 y 1005 px el rincón mide 240 px.
- **Escritorio amplio, desde 1600 px**: la estructura es la misma y todo crece
  para que el panel no quede vacío. La base tipográfica pasa de 16 a 17 px (18
  desde 2200 px; los tamaños de texto de accesibilidad suben a la par), el
  título llega a 3,25 rem (55 px) y crecen la `.duo`, la columna del chat, la columna
  derecha, el rincón y el campo (§7.4). El marco no pasa de 2560 px de ancho:
  más allá queda centrado.

### 7.2 Móvil (< 900 px)

| | Móvil |
|---|---|
| Navegación | Barra inferior de vidrio, flotante (`--bar-h` 64 px, radio 22 px, a `--s3` de los bordes y a `max(12px, safe-area)` del pie): **Hoy, Chat, ◆, Agenda, Memoria**. El marcador de la pestaña activa es una pastilla que se desliza con smooth |
| Diamante | Al centro de la barra; respira en reposo. Al tocarlo abre la voz |
| Campo de escritura | El compositor de Chat, con el selector de modo corto adentro. No hay campo global |
| Cabecera | La marca, la lupa y el avatar de **Vos** |
| Buscar | La lupa abre la paleta |
| Hojas | Hasta 640 px suben desde abajo con asa y se cierran arrastrando hacia abajo, con resistencia; más anchas, entran por la derecha (§7.7.3) |

### 7.3 El marco de escritorio (≥ 900 px)

```
┌───────────────────────────────────────────────────────────────────┐
│ (Y)  ┌────────────────────────────────────────┐  ┌───────────────┐ │
│ ┌──┐ │                                        │  │ Buscar…    ⌘K │ │
│ │◇ │ │        PANEL PRINCIPAL                 │  ├───────────────┤ │
│ │▢ │ ◖◆      (la sección)                     │  │ pila          │ │
│ │▢ │ │                                        │  │ (adelante, en │ │
│ │▢ │ │                         ╭──────────────┤  │  marca)       │ │
│ └──┘ │                         │   rincón     │  ├───────────────┤ │
│      │ (◆ Decile algo a Ynara…)│              │  │ abanico   (○) │ │
│ (M)  └─────────────────────────┴──────────────┘  └───────────────┘ │
└───────────────────────────────────────────────────────────────────┘
```

Toda la app es un dispositivo de bordes muy redondeados sobre el territorio
tenue. Los paneles se separan por un **canal** plano; la profundidad la dan las
sombras en capas y la luz arriba de cada panel. **En el marco scrollea el
panel, no el documento.**

- **Riel** (`--rail-w` 72 px): arriba la **insignia** (círculo de 72 px en
  `--grad-isotipo` con el isotipo blanco); debajo, una píldora vertical con los
  íconos de Hoy, Chat, Agenda y Memoria (44 px cada uno; el activo, un círculo
  en `--grad-brand` con el ícono blanco que se desliza con smooth); entre 900 y
  1319 px suma la lupa (en 1320 la búsqueda pasa a la columna derecha). Al pie,
  el avatar de **Vos** (52 px).
- **Accesos de la sección** (debajo de la píldora del riel, `RailActions`): una
  segunda píldora del mismo material con uno o dos verbos de la pantalla en
  íconos de 44 px. Chat: «Nueva charla» y «Charlas»; Agenda: «Nuevo evento» y
  «Nuevo recordatorio»; Memoria: «Recordar algo» (deja «Recordá que » en el
  campo global); Hoy: «Sumar un pendiente». Sin marcador ni relleno de marca,
  para no competir con la sección activa ni con la insignia; la píldora de
  secciones no se mueve. Si el acceso es el lugar donde ya estás (el inicio del
  chat), lleva `aria-current` y solo la tinta plena, sin disco. Existe desde 900
  px y con al menos 40rem (640 px) de alto; con menos, o en el celular, la
  pantalla conserva esos accesos en su lugar. Nada vive solo en el riel, y el
  riel no repite lo que la pantalla ya muestra: un control de la pantalla pasa
  al riel solo si la pantalla lo esconde (la cabecera del chat en el marco).
- **Etiqueta del riel** (`.y-rail-tip`): cada control del riel (secciones, lupa,
  Vos y accesos) muestra su nombre a la derecha del ícono, a `--s2`, sobre el
  canal y sin correr nada: píldora `--panel-2` con `--elev-1`, texto `--fs-small`
  en `--ink-deep`. Si el control tiene atajo de teclado, va al lado del nombre,
  como en «Nueva charla». Con el puntero entra con fundido (`--d-fast`, solo con puntero
  fino); con el foco del teclado aparece sin animar. Es `aria-hidden`, porque el
  nombre ya está en el `aria-label`; por eso el riel no lleva `title`.
- **Panel principal**: el contenido de la sección. Abajo a la izquierda, flotando
  dentro del panel, el **campo global** («Decile algo a Ynara…», `--dock-h`,
  ancho `min(460px, …)`) con el selector de modo; el velo debajo (§4.6).
- **La muesca**: un mordisco suave en el borde izquierdo del panel, del color
  del canal, con **el diamante de Ynara** adentro (botón de 48 px del mismo
  material que el panel, sin sombra propia). Abre la voz. **Sigue a la sección
  activa** y se desliza con smooth a la altura de su ícono: Ynara está donde
  estás vos. Con menos movimiento, salta. El panel deja 60 px de aire a la
  izquierda para que nunca pise el contenido.
- **El rincón**: el ángulo inferior derecho del panel se recorta con esquina
  invertida y aloja un panel chico (§7.7.4). La columna del panel nunca pasa por
  debajo de él.
- **Columna derecha** (`--side-w` 300 px, desde 1320 px): una píldora de
  búsqueda (52 px, abre la paleta, ⌘K), la **pila** pegada debajo y el
  **abanico** ocupando el alto que sobra, con el mismo canal entre los tres. La
  columna nunca queda en blanco: en Hoy, sin nada para después, el abanico muestra
  los recordatorios que vienen y, sin ninguno, ideas para hacer con Ynara. Una
  pantalla sin pila o abanico propios muestra los del marco («Para empezar»,
  «Atajos»).
  **Por debajo de 1320 px la pila y el abanico no existen**: nada importante
  vive solo ahí.

### 7.4 Medidas del marco

| Token | Valor |
|---|---|
| — (margen del dispositivo) | 16 px |
| `--gap` (canal) | 14 px |
| `--rail-w` | 72 px |
| `--side-w` | 300 px · 1600+ `clamp(300px, 19vw, 400px)` |
| `--frame-r` / `--panel-r` | 36 / 28 px |
| `--frame-out` (afuera) | Marfil `#E4DFD5` · Noche `#141925` |
| `--canal` | Marfil `#EBE7DF` · Noche `#191F2E` |
| `--panel` / `--panel-2` | `--bg` / `--surface` |
| `--corner-w` | 300 px · 1320+ `clamp(250px, 21vw, 380px)` · 900–1319 280 px · 900–1005 240 px |
| `--corner-h` | el alto real del rincón (lo mide el código), mínimo 112 px |
| `--col-duo` | 1120 px · 1600+ `clamp(1120px, 74vw, 1520px)` |
| `--col-chat` | 768 px · 1600+ 880 px |
| `--dock-w` (el campo global) | 460 px · 1600+ `clamp(460px, 30vw, 600px)` |
| — (ancho máximo del marco) | 2560 px, centrado |

### 7.5 La grilla de dos columnas (`.duo`)

Para que el panel use el ancho: `.duo` con `.duo-main` y `.duo-side` (y
`.duo-full` para lo que ocupa las dos, como un titular).

- Menos de 1006 px: una columna igual a `--col`.
- Desde 1006 px: `minmax(0, 1.5fr) minmax(0, 1fr)`, `column-gap` `--s6`, ancho
  `min(var(--col-duo), 100%)` (1120 px; en escritorio amplio crece, §7.4).
- La secundaria va **arriba a la derecha** y el rincón **abajo a la derecha**:
  tenela corta o con su propio alto máximo.
- El chat no usa `.duo`: usa una sola columna de lectura ancha (`--col-chat`).
- Las grillas de Semana y Mes de la Agenda van en `.duo-full` y sin rincón; la
  Semana scrollea en su propia caja, que llega hasta el velo del campo global
  (un solo scroll).

### 7.6 Reglas de estructura

- El orden es **Hoy · Chat · Agenda · Memoria** (+ **Vos** como destino de
  cuenta), definido una sola vez y compartido entre web y móvil.
- La sección personal se llama **«Vos»** — coherente con el voseo de la marca.
- **Nunca** una fila de palabras arriba como navegación: eso es un sitio web.
- **El modo se elige donde se escribe**: el selector vive dentro del campo
  global y del compositor del chat, como el selector de modelo de los asistentes
  actuales. Nunca dos selectores a la vez. «Auto» aparece solo si el backend lo
  habilita, va primero y se dibuja con el diamante hueco. Al cambiar de modo, el
  tinte hace un fundido y una onda del color nuevo sale del diamante; sin
  meta-relato.
  - Desde 900 px es un menú (§7.7.9) que nace del selector: cada modo con su
    diamante y un renglón que dice para qué sirve, y la tilde en el elegido.
  - Por debajo de 900 px es una hoja, «¿Cómo te acompaño?», y el selector del
    compositor muestra solo el diamante.
  - En una charla ya empezada, el modo se cambia solo si hay «Auto»; si no, el
    compositor dice con cuál va.
- El campo global está, desde 900 px, en todas las secciones menos Chat, que
  tiene su compositor; al enviar abre una charla con ese texto.
- Buscar es la **paleta** (⌘K / Ctrl+K), no una página.
- Hojas con `overscroll-behavior: contain`; botones con
  `touch-action: manipulation`. El navegador también se tematiza: selección,
  cursor de texto, barras de scroll y `theme-color` por tema.
- Foco visible siempre: contorno de 2 px en `--accent-text` con 2 px de
  separación; sobre la superficie de marca, blanco; en alto contraste de
  Windows (`forced-colors`), `Highlight`. Ninguna sombra lo pisa.
- **Sin conexión**, una franja (§7.7.11) va arriba del contenido y lo empuja, no
  lo tapa: «Sin conexión. Ves lo último que traje.». En Chat no va: lo dice el
  compositor.
- **La barra del navegador** toma el color del tema puesto en la app, también si
  no es el del sistema.
- **Instalar** se ofrece una sola vez, después del primer recordatorio cargado a
  mano: «¿Me querés más a mano?», con «Instalar» y «Ahora no». En iPhone, donde
  se instala a mano, explica cómo. También está, discreto, en el primer paso de
  la bienvenida y en Vos, grupo «Avisos».

### 7.7 Componentes compartidos

#### 7.7.1 Pila (`StackCards`)

Hasta 3 cartas superpuestas como una billetera. Carta de 168 px, radio 24, cada
una de atrás corrida 44 px hacia arriba y 4,5 % más chica. La de adelante va en
`--grad-brand` con letras blancas y su título en `--fs-sub`, que se corta con «…» si no entra (tres renglones con subtítulo, cuatro sin él); las de atrás muestran en su franja una línea con título y dato: el dato va entero a la derecha y el título se corta con «…» (si el dato de adelante es largo, la franja lleva uno corto, `tabMeta`) (la segunda sobre tinte al
10 %, la tercera sobre suave). Al pasar
el puntero o con foco, la pila se abre a 62 px con smooth. Tocar una de atrás la
trae adelante (sube de capa a mitad del viaje); tocar la de adelante abre lo
suyo.

#### 7.7.2 Abanico (`FanCards`)

Hasta 4 cartas y un botón circular de 40 px. Se acomoda al alto que tiene:

| Alto del hueco | Forma |
|---|---|
| ≥ 26,75 rem (428 px con la letra base) | Escalón: cartas de 120 px que suben de a un renglón de título más uno de dato (`--fan-step`, 67 px con la letra base), con -2° cada una; en las de atrás, el título en un renglón. Va anclado arriba, `--s5` debajo de la cabecera: lo que sobra de alto queda abajo, nunca entre el título y las cartas |
| 300 px – 26,75 rem | Abanico: cartas de hasta 210 × 200 px que rotan -12° cada una (-17° al pasar el puntero); solo la de adelante muestra texto |
| < 300 px | Lista: la de adelante primero, título y dato en una línea cada uno |

Las de atrás llevan el tinte del modo, no un gris. En el escalón, el subtítulo
de cada carta va en `--ink`, no en `--ink-soft` (§2.8).

#### 7.7.3 Hojas y diálogos

- Desde 640 px: entran por la derecha (440 px) con smooth; salen con la inversa
  al 60 % del tiempo. Fondo `--overlay` con fundido; lo de atrás se achica.
- Hasta 640 px: suben desde abajo hasta el 92 % del alto, radio 20 arriba, asa de 36 ×
  5 px; se cierran arrastrando desde la cabecera.
- Modal: 400 px, radio 20, entra desde .96 con snappy.
- Mientras una hoja se va no recibe clics (nada de «Guardar» doble), y con un
  pedido en curso no se cierra.
- Una confirmación (`ConfirmModal`) nombra lo que va a pasar en el botón; en
  rojo si destruye.
- Las hojas de un evento o un recuerdo abren **en lectura**; editar es un toque.
- **Portada** (`cover` en `DragSheet`): solo esas dos hojas, y solo en lectura. La
  cabecera es una superficie con 8 px de aire alrededor y radio `--r-brand`: la de
  marca en el tinte del modo (un evento; sin modo, el de Memoria) o Noche profunda
  (un recuerdo). Arriba, un renglón chico con «Cerrar»; abajo, lo que se lee en
  `--fs-sub`. Al editar vuelve la cabecera de siempre. No lleva textura.

#### 7.7.4 Rincón (`CornerChips`)

Un título (Space Grotesk, `--fs-body`) y chips de 34 px (44 en táctil) que
llenan hasta 3 filas (la fila se cuenta en rem: `max(34px, 2.125rem)`; el chip con porqué muestra 2 renglones de rótulo y 2 de porqué como mucho); el paginado (rayitas de 28 × 24 px) aparece solo si no
entran. El chip primario o presionado va en `--grad-brand`. Sin rincón, el panel
queda entero.

#### 7.7.5 Avisos (`Toast`)

Píldora en `--ink-deep` con texto `--bg`, `--elev-3`. Entran desde abajo con
snappy; se apilan hasta 3 (los de atrás 10 px más arriba, 5 % más chicos, sin
texto que asome e `inert`). El filete de deshacer se consume en 6 s y se pausa
con el puntero o el foco. Con una hoja abierta, salen adentro de ella. Uno de
error va en `--error` y se anuncia enseguida. Nunca para un error de formulario
(va inline).

#### 7.7.6 Paleta

Ancho `--col`, a 14 vh del techo, radio `--panel-r`, `--elev-3`, un filete de 3
px en `--grad-brand` arriba. No se anima. Busca eventos, pendientes, charlas y
recuerdos, y también lleva a una sección, cambia el modo o el tema, abre la voz y
le pregunta a Ynara lo escrito. Un recuerdo sensible sale con su fecha, sin el
texto.

#### 7.7.7 Segmentado, switch, chips

- **Segmentado** (`Segmented`): sobre suave con el elegido en superficie. De dos
  a cuatro opciones cortas que se excluyen, como las vistas de Agenda.
- **Switch**: de 44 × 26 px, con la perilla que se desliza con snappy. Para un
  ajuste que cambia en el momento, sin «Guardar». Mientras guarda no responde y
  conserva el foco.
- **Chips**: de pastilla con filete marcado; prendido, en `--ink-deep`. Para una
  acción corta, un filtro o elegir entre pocas cosas. Si se pueden elegir
  varias, la elegida lleva una tilde.

#### 7.7.8 Campos y casillas

- **Campo** (`Field`): la etiqueta arriba, siempre a la vista, y la ayuda
  debajo. El error toma el lugar de la ayuda y dice cómo arreglarlo. El contador
  va en el renglón de la etiqueta; avisa, no corta. Al enviar con errores, el
  foco va al primero.
- **Contraseña** (`PasswordField`): se puede ver, avisa si están activadas las
  mayúsculas y, si es nueva, muestra los requisitos, que se marcan al escribir.
- **Casilla** (`Checkbox`): para elegir varias. Se toca toda la fila, con su
  ayuda, como los modos en la bienvenida.
- **Radio** (`RadioGroup`): para elegir una cuando cada opción necesita
  explicarse; si son cortas, segmentado. Sin pantalla que lo use hoy; queda en
  el kit.
- **Botón** (`Button`): principal, contorno, discreto y peligro. Mientras
  trabaja muestra el diamante pensando y al terminar una tilde, sin cambiar de
  ancho ni perder el foco.

#### 7.7.9 Menús, desplegables y ayudas

Nacen del control que los abre. Hasta 640 px, el menú, el desplegable y el panel
son una hoja que sube. Escape cierra solo lo de adelante y devuelve el foco.

- **Menú** (`Menu`): acciones sobre algo. Cada opción puede llevar ícono, ayuda,
  atajo o tilde; la que borra, en rojo. Una apagada no hace nada, pero se
  alcanza con el teclado y dice por qué.
- **Menú de acciones** (`ActionMenu`): el mismo menú con clic derecho, la tecla
  de menú o apretar largo, en eventos, pendientes, charlas y recuerdos. Es un
  atajo: lo que ofrece también está a la vista. Con texto seleccionado queda el
  del navegador.
- **Desplegable** (`Select`): elegir una de una lista cerrada, como la
  anticipación de los avisos.
- **Lista con búsqueda** (`Combobox`): para una lista larga. Sin pantalla que la
  use hoy; queda en el kit.
- **Panel** (`Popover`): algo chico que se abre al lado de su botón sin tapar la
  pantalla, como un calendario.
- **Etiqueta** (`Tooltip`): el nombre de un control que es solo ícono, con su
  atajo si tiene. Reemplaza al `title`. Sale con el puntero quieto o al llegar
  con el teclado; en táctil no aparece, así que nada importante vive solo ahí.

#### 7.7.10 Fecha, hora y repetición

- **Cuándo** (`WhenField`): se escribe («el jueves a las 10») y dice qué
  entendió, o se elige con chips de día y la hora.
- **Calendario** (`CalendarPicker`): un mes chico, con un punto en los días que
  ya tienen algo. Una parada de Tab y flechas adentro.
- **Hora** (`TimePicker`): se escribe de corrido («930», «9 pm») o se elige de a
  15 minutos. Si no la entiende, dice cómo escribirla.
- **Duración** (`DurationField`): 30 minutos, 1 hora, 2 horas u otra; dice a qué
  hora termina.
- **Repetición** (`RepeatField`): nunca, todos los días, de lunes a viernes o
  los días que se elijan, y hasta cuándo. Una regla que no sabe editar la
  muestra en palabras y no la pisa.

#### 7.7.11 Filas, listas y estados

- **Fila** (`Row`, dentro de `RowList`): título, un renglón chico y lo que va a
  los costados. Es un enlace, un botón, una casilla o un dato quieto, una sola
  cosa; sus otros botones van fuera de la zona que se toca.
- **Lista animada** (`AnimatedList`): lo nuevo aparece, lo que se saca se
  desvanece y el resto se acomoda; al abrir no se anima. Si se borra la fila con
  foco, pasa a la vecina. En pendientes, charlas y recuerdos.
- **Deslizar** (`SwipeRow`): en un pendiente, con el dedo, lo da por hecho.
  Siempre hay un botón que hace lo mismo.
- **Franja** (`Banner`): algo que dura y vale para toda la pantalla, como estar
  sin conexión. Una sola a la vez, montada siempre para que el lector la oiga.
  Lo que pasa y se va es un aviso (§7.7.5).
- **Vacío** (`EmptyState`): dice qué falta y siempre ofrece una acción.
- **Error de carga** (`LoadError`): dice qué no se pudo traer, con «Reintentar»,
  en el lugar de lo que falta.
- **Cargando** (`Skeleton`): una silueta con el alto de lo que viene, para que
  nada salte.

#### 7.7.12 Plegado, pestañas y números

- **Plegado** (`Disclosure`): lo que se usa poco, a un toque y en el lugar. El
  renglón dice qué hay adentro; si ahí hay un error, se abre solo.
- **Pestañas** (`Tabs`): secciones de una misma pantalla. Sin pantalla que las
  use hoy; quedan en el kit.
- **Número** (`AnimatedNumber`): el que cambia a la vista, como la cuenta
  regresiva de «Lo próximo»; el nuevo entra desde abajo si sube y desde arriba
  si baja.
- **Medidor** (`Meter`): cuánto se usó de un tope, siempre con el número en
  texto. En el uso del plan.

---

## 8. Pantallas

- **Hoy — el día es finito.** Saludo, «Lo próximo», el hilo del día con eventos
  y recordatorios, como mucho **cinco** pendientes, y cierra con una línea. No
  es un feed. Con `.duo`, hilo y pendientes lado a lado.
  - **El «Ahora».** La sugerencia de Ynara, con su «por qué», va en el «Ahora»
    del hilo, una sola propuesta por vez. Su frase siempre es verdad sobre el
    hilo, recordatorios incluidos.
  - **Los avisos** se ofrecen ahí mismo, en el lugar de la sugerencia, una sola
    vez por dispositivo: cuando hay un recordatorio o un evento por delante y el
    navegador nunca pidió el permiso, «¿Te aviso a la hora?» con «Prender
    avisos» (pide el permiso en el mismo toque) y «Ahora no». Cualquier
    respuesta lo cierra para siempre; sin respuesta, se cae solo a los tres
    días. Al irse, el foco pasa al título del «Ahora» que entra.
  - **Primeros pasos:** una cuenta nueva los encuentra en el «Ahora» durante sus
    primeras dos semanas, contadas desde `created_at` (el dato es del servidor:
    una cuenta vieja no los ve), uno por vez y en orden: charlar con Ynara y
    agendar algo (abren el chat vacío, agendar en Productividad: nada sale a
    nombre de la persona), traer Google Calendar (con el flujo de Vos, si está
    disponible y no conectado; si Google no carga, se saltea) y prender los
    avisos (la misma propuesta, «¿Te aviso a la hora?», si este dispositivo
    puede, nunca pidió el permiso y ya hay algo de qué avisar). Cada paso lleva
    su porqué en un renglón, una acción y «Ahora no», y mientras se decide el
    «Ahora» reserva su alto.
  - **Cuándo se dan por hechos:** solo con el dato real (una charla en el
    servidor o una respuesta en este dispositivo, un evento o un recordatorio,
    el calendario conectado, la suscripción activa); lo hecho y el «Ahora no»
    quedan guardados en el dispositivo, por cuenta; si el dato falla, el paso se
    saltea. Después de un «Ahora no», ni pasos ni avisos hasta mañana; la ayuda
    concreta del día sigue. Un paso cede si algo está pasando o empieza dentro
    de una hora (el «Ahora» marca el presente). Nunca una lista, una barra de
    progreso ni «2 de 4».
  - **Consejos:** la sugerencia ligada a un pendiente con hora («Preparate
    para…», sin modo) es la única que bloquea un rato (sin hueco, deja escrito
    «Ayudame a prepararme para…»); el consejo del día por modo va solo si al día
    no le queda nada con hora (ni eventos ni recordatorios) y abre el chat en su
    modo con el pedido escrito, sin mandarlo (el de Bienestar abre la charla
    vacía; el de Memoria lleva a la red).
  - **Pendientes.** Con más de cinco, «Y 3 más» los despliega ahí mismo. Tocar
    la fila lo da por hecho, con «Deshacer»; el lápiz abre su hoja. El tirador
    lo cambia de lugar, arrastrando o con las flechas, y ese orden manda; sin
    él, va primero lo importante, después lo atrasado, lo que tiene hora y el
    resto. Lápiz y tirador aparecen con el puntero o el foco; en táctil,
    siempre. Se suma al pie, en «Sumar un pendiente», que entiende el día
    escrito.
  - **Lo hecho.** Lo que se cierra en la visita queda tachado en su lugar; lo de
    antes pasa a «Hechos hoy», plegado y con su cuenta, y tocarlo lo reabre. Sin
    nada pendiente, «Eso es todo por hoy.».
  - **Para después.** Lo que no es de hoy va al costado, debajo de los
    pendientes; desde 1320 px, en el abanico. Al final, «Contame de vos»
    mientras falte.
  - **Con el día vacío,** «Hoy no tenés nada agendado.» con «Agendar algo», y el
    rincón cambia sus chips en lugar de sacarlos: «¿Qué tengo mañana?» y «Cómo
    usar Ynara» (la guía) en vez de «¿Qué tengo hoy?» y «Recordame algo» (la
    guía, también con el paso de agendar a la vista).
  - **Rincón:** atajos para pedirle a Ynara («¿Qué tengo hoy?», Hablar,
    «Recordame algo»); no repite lo que ya está en pantalla. **Pila:** lo
    próximo y los dos eventos siguientes; desde las 20 hs, «Cómo te fue hoy» va
    adelante y el panel no lo repite desde 1320 px (sin pila, es un enlace al
    cierre). **Abanico:** «Para después»; sin nada ahí, los recordatorios que
    vienen y, sin ninguno, ideas para hoy.
- **Agenda — el mismo calendario en tres escalas.** Un segmentado en la cabecera
  elige **Día · Semana · Mes** (`?vista=semana|mes`; sin parámetro, Día, que es
  la de entrada); las flechas mueven una semana (Día y Semana) o un mes (Mes),
  «Hoy» vuelve a hoy y el día elegido se conserva al cambiar de vista. En el
  celular, el «+» («Nuevo evento») va junto al segmentado; en el marco está en
  el riel.
  - **Día**: la tira de días y el hilo del día elegido (toda secuencia en el
    tiempo es un vínculo vertical con nodos), con el resumen «Tu día» al
    costado. El alta en lenguaje natural («Dentista mañana 19 hs») va al pie del
    hilo.
  - **Semana** (desde el marco): grilla de lunes a domingo con el eje de horas,
    una fila «Todo el día» arriba y el diamante en la hora actual; cada evento
    es un bloque en el tinte de su modo mezclado con la superficie (texto en
    tinta, sin borde lateral ni gradiente), los que se pisan se reparten el
    ancho y tocar un hueco propone un evento a esa hora. Los recordatorios van
    en la misma grilla, a su hora, sobre fondo liso y con contorno. El bloque es
    un solo texto, la hora y después el título, recortado a lo que entra; si los
    que se pisan dejan el carril por debajo de 4 rem, el bloque muestra solo la
    hora (el título queda en su nombre accesible y en la hoja); la grilla
    scrollea en su caja con un velo arriba y al pie cuando hay más. Tocar la
    cabecera de un día lo abre en Día.
  - **Semana en el celular**: una lista por día con la gramática del hilo; en la
    semana de hoy, la lista arranca en hoy (los días que pasaron se abren desde
    su cabecera).
  - **Mes**: las semanas que tocan el mes (cuatro a seis), lunes primero, con
    filetes finos; las filas se reparten el alto hasta el velo del campo global
    y cada día muestra los renglones «nodo + título» que entran (lo de días
    enteros primero) y «+N más» (o «N eventos» si no entra ninguno); al abrir,
    la semana de hoy queda a la vista. Tocar un día lo abre en Día. En el
    celular, puntos: tocar un día lo elige y su hilo aparece debajo, sin salir
    del mes.
  - **Títulos y tira**: el título de Semana va con los meses cortos cuando la
    semana cruza de mes o lleva el año («28 dic al 3 ene 2027»; el lector de
    pantalla lo oye entero), y la tira queda a la misma altura en las tres
    vistas (en el celular, en Día, «Hoy» va en el renglón de la fecha para no
    quitarle ancho al título).
  - **Días enteros** (día completo o 24 h o más): en la fila de arriba (Semana),
    primero (Mes) y al tope del hilo como «Todo el día» (Día). En la pila, un
    evento de varios días es una sola carta.
  - Semana y Mes ocupan las dos columnas (`.duo-full`) y no llevan rincón ni
    campo propio (tocar un hueco de la semana propone un evento; para escribir
    está el campo global). No hay Lista ni arrastrar para mover.
  - **Alta.** Lo escrito y el «+» llegan a la misma hoja, «Revisá antes de
    agendar»: muestra cómo queda, avisa si se pisa con otro o si ya pasó, y deja
    pasarlo a recordatorio. El formulario pide qué, cuándo, cuánto dura y el
    modo; todo el día, repetir, dónde, el enlace de la reunión y las notas van
    en «Más opciones», plegado hasta que tiene algo.
  - **La hoja de un evento.** Un evento se cambia desde su hoja o pidiéndoselo a
    Ynara. La hoja: en la portada, cuándo es y cuánto falta, el título, y el
    modo, el lugar y lo que dura; «Entrar a la reunión», si tiene enlace;
    «Mover», «Duplicar» y «Prepararme» (deja el pedido escrito en el campo
    global, sin mandarlo); «Copiar o descargar»; las notas; «Ese día», con lo de
    antes, este evento (el diamante) y lo de después, los ratos libres desde 30
    minutos y con quién se pisa; cada cuánto se repite, con sus fechas, y si
    avisa, con la anticipación elegida en Vos. «Editar» es la acción principal.
    Uno de Google es de solo lectura.
  - **Una serie** se edita entera, sin tocar la fecha: ahí también cambia o deja
    de repetirse. «Mover» cambia solo la fecha que se ve, que queda como un evento suelto; si es la única que le queda, explica cómo hacerlo. No lleva «Duplicar». Borrar pregunta «Solo esta
    fecha» o «Toda la serie». Guardar, mover una fecha y borrar se deshacen.
  - **Recordatorios.** Se cargan a mano desde el riel o el abanico, o
    pidiéndoselos a Ynara. Uno que se repite dice cada cuánto en el renglón de
    abajo («Todos los días», «De lunes a viernes») en lugar de «Recordatorio»,
    acá y en Hoy. Un recordatorio son dos botones pegados, sin hueco muerto: la
    hora y el círculo (el `.y-check` de los pendientes, opaco sobre el vínculo)
    lo dan por hecho, solo ese día si se repite («Hecho por hoy.», con
    «Deshacer»); el texto abre su hoja, con «Posponer» (10 minutos, 1 hora o al
    otro día, cada una con la hora que resulta), «Borrar», «Editar» y «Hecho».
    Si ya sonó, cuenta desde ahora («En 10 minutos»); si falta, desde su hora
    («10 minutos más tarde»).
  - **Recordatorios que se repiten.** Posponer mueve solo ese día, y no ofrece
    uno en que ya le toca repetirse. Editar y borrar van a la serie entera
    («Borrar la serie»); cada cuánto se repite se cambia al editar. Todo se
    deshace. La repetición de un día futuro lleva un nodo gris en lugar del
    círculo: su hoja solo deja editar y borrar la serie.
  - **Vacía**, dice que no hay nada, ofrece «Agendar algo» e invita a escribir
    el evento en el campo; si no hay nada en lo que se ve y Google Calendar está
    disponible y sin conectar, la misma frase ofrece «traé tu Google Calendar»
    como enlace (secundario al campo, igual en las tres vistas); con el día
    vacío, Día no suma el resumen («Un día libre» repetiría el vacío). Sin nada
    ese día ni por venir, al costado va «Para empezar»: tres filas con cosas
    para pedir o cargar. Lo que se le pide a Ynara desde acá sale en
    Productividad (o en Automático).
  - **Rincón** (solo en Día): «Agenda rápida», con atajos a un día y pedidos a
    Ynara. **Pila:** los próximos días con eventos. **Abanico:** recordatorios.
- **Chat — editorial, no mensajería.** La respuesta sin burbuja, a medida de
  lectura; lo de la persona en una burbuja con el tinte. Columna `--col-chat`,
  velo bajo el compositor. Streaming interrumpible. El chat se queda pegado
  abajo; el botón para bajar aparece solo si la persona subió. Región
  `aria-live="polite"` sobre el mensaje en curso.
  - **Cada mensaje dice su hora:** debajo de la pregunta y al final del pie de
    la respuesta (en el celular, la de la respuesta queda para el lector). Sobre
    la pregunta, «Copiar» y «Editar»; una larga se pliega con «Ver todo».
  - **El pie de la respuesta:** «Copiar», «Escuchar» (lee solo esa) y «Repetir»,
    que en la última es un menú con «Más corta» y «Más detallada». Lo que Ynara
    hizo va en una tarjeta, con «Ver» y «Deshacer». Lo que falla se dice en una
    línea calma, con «Reintentar» o «Seguir».
  - **El compositor:** Enter manda y Shift + Enter baja de renglón; en táctil,
    Enter baja de renglón y se manda con el botón. Con el campo vacío, la flecha
    arriba edita la última pregunta. Lo escrito y no mandado queda como borrador
    de esa charla. Sin conexión, lo dice ahí.
  - **El inicio:** «¿De qué hablamos?», las sugerencias y «Seguir una charla».
    Tocar una sugerencia la manda en su modo; la que agenda completa el campo y
    espera. No se guarda una charla hasta el primer mensaje.
  - **La primera vez** (sin charlas en el dispositivo ni en la cuenta), Ynara
    saluda en lugar de «¿De qué hablamos?»: «Hola, {nombre}.» y una línea que
    propone por dónde arrancar con lo que eligió en la bienvenida («Para ordenar
    tu día o estudiar, arrancá por acá o escribime lo que quieras.»), sin
    preguntas de sí o no; las sugerencias de esos modos van primero. Es texto
    fijo del front: no pasa por un modelo ni se guarda. Entra con `--rise` una
    sola vez por dispositivo. Mientras no se sabe si es la primera vez (hasta
    1,5 s), el inicio de siempre ocupa su lugar sin verse.
  - **«Charlas»**, en una hoja: buscador por título y por lo que se dijo (tocar
    un resultado lleva al mensaje), las fijadas arriba y el resto por fecha. El
    «⋯» de cada una, el clic derecho o apretar largo llevan a cambiarle el
    nombre, fijarla, compartirla o borrarla. Borrar es al toque, con «Deshacer»,
    y avisa que lo guardado queda en Memoria. Las charlas viven en el
    dispositivo y tienen un tope: cerca de él, la hoja lo dice; las fijadas no
    se van.
  - **Atajos:** una hoja los lista; se abre con `?` o desde la cabecera, solo
    con puntero fino en el marco.
  - **Rincón:** no lleva, el compositor ocupa ese lugar. **Pila:** charlas
    recientes (la activa adelante). **Abanico:** recuerdos usados en la charla.
    Sin charlas o sin recuerdos, el ejemplo del marco.
- **Voz — la esfera.** Pantalla completa sobre fondo liso (`--surface` en
  Marfil; en Noche, el lienzo `--bg`), sin textura. Al centro, una esfera en el
  tinte del modo (`--grad-brand`, con volumen de sombras internas y una sombra
  de color debajo), con la marea adentro (las ondas del territorio, recortadas
  por el círculo) y el diamante blanco al centro; afuera, el aura (un anillo
  fino en el tinte). Se mueve con el volumen **real**: el del micrófono al
  escuchar y el del audio de la respuesta al hablar. El diamante **viaja desde
  la muesca** (escritorio) o la barra (móvil) con el color de su origen; la
  esfera aparece detrás al llegar y recién ahí el diamante se aclara. Al salir,
  la esfera se va primero. Debajo, el estado, lo que dijiste, la respuesta
  (`--fs-sub`) y lo que Ynara hizo. Controles: la esfera, una salida y el
  teclado como secundario. Sin permiso del micrófono, dice cómo darlo y ofrece
  «Reintentar». Lo hablado queda en el chat.
- **Memoria — la red al frente.** Sobre Noche profunda. Cada nodo es un recuerdo
  real; el elegido se vuelve diamante. Con `.duo`, el titular, la red ancha y la
  lista a la izquierda; la tarjeta del recuerdo arriba a la derecha, quieta y
  nunca más alta que el aire sobre el rincón (los vinculados se recorren
  adentro).
  - **La tarjeta.** La cita del recuerdo va hasta seis renglones; si no entra,
    «Leer más» la abre entera, y en el marco se recorre adentro de la tarjeta.
    Una frase va como título (600); un resumen de más de 100 caracteres, en peso
    de lectura (400). Debajo, en un renglón, qué es, cuándo y si es sensible; de
    dónde salió va en la hoja. El enlace que la abre dice lo que se puede:
    «Corregir u olvidar», o «Ver u olvidar» si no se corrige.
  - **La hoja del recuerdo** lleva portada (§7.7.3): arriba, el diamante de la
    capa con qué es y cuándo, y en grande, según la capa. Un hecho, su frase,
    con el dibujo de sus vecinos y el diamante en el centro. Un momento, su día;
    lo que pasó va abajo. Una costumbre, qué notó Ynara («Foco horario: mañana»)
    y qué tan presente la tiene: cinco diamantes y una frase, nunca un
    porcentaje. Un texto de más de 100 caracteres va abajo, en `--fs-body`.
    Después, los temas, como datos (fondo `--soft`, sin contorno ni el alto de
    un chip que se toca); «Recuerdos cercanos», hasta cuatro, con su porqué,
    para pasar de uno a otro; y al final, en chico, de dónde salió, con
    «Abrirla» si la charla está en el dispositivo. El tono y el ánimo que el
    resumen infiere no se muestran.
  - **La red** es un lienzo que se recorre, como un grafo: arrastrar el fondo lo
    mueve, Ctrl/⌘ + rueda o el pellizco acercan hacia el cursor (la rueda sola
    es de la página; en el celular un dedo scrollea y, con zoom, mueve el
    lienzo) y una barra abajo a la izquierda lleva el buscador y tres controles
    que acercan, alejan y encuadran (doble click en el fondo, o `0`, también
    encuadra). Dibuja hasta 60 recuerdos, los más nuevos; con más, una nota lo
    dice («La red dibuja 60 de 84 recuerdos.»).
  - **Puntos y rótulos.** No crecen con el zoom: crece el espacio entre ellos.
    Pasar el cursor por un punto (o enfocarlo) deja pleno su vecindario,
    enciende sus vínculos, baja el resto a .3 y muestra su rótulo (las primeras
    palabras del recuerdo; uno sensible dice «Sensible», nunca su texto); desde
    zoom 1,6 se leen todos, y el que pisaría a otro, a un punto encendido o a la
    barra, o no entra entero en la ventana, no se dibuja (con la vista movida,
    el borde se desvanece en `--s3`). El de lo que se mira va siempre: si a los
    costados no entra, prueba arriba y abajo (centrado o corrido, adentro de la
    ventana) y, sin lugar libre, va donde menos tapa. Lo que se mira y lo
    buscado evitan también los puntos bajados si hay otro lugar. El tamaño del
    punto crece con sus vínculos, que son derivados (tema y misma charla), no
    enlaces entre notas.
  - **Nombres de isla.** Tampoco pisan puntos ni se pegan entre sí; contra el
    borde de la ventana se corren hacia adentro, y si igual no entran, no se
    dibujan. Solo puede quedar sin nombre, por debajo de 900 px, una isla de dos
    puntos o menos; una de tres o más lleva siempre su nombre.
  - **Tocar y buscar.** Un punto se arrastra (4 px separan arrastre de click) y
    queda donde lo dejaste durante la visita; encuadrar lo devuelve. Un solo
    buscador, en la barra de la red: baja lo que no coincide sin reordenar y
    filtra la lista; Enter elige y centra el primero. La red se teje la primera
    vez de la sesión; tocar un punto lo lleva como diamante a su hoja (View
    Transitions). Teclado: una parada de Tab, flechas, Inicio/Fin, Enter,
    `+`/`-`/`0`, Escape suelta el vecindario.
  - **La lista, «Todos tus recuerdos».** Por fecha o por tema, a elección; los
    temas llevan títulos fijos y siempre en el mismo orden. La cuenta es la
    real; mientras falten páginas dice cuántos se ven de cuántos («Viendo 60 de
    84»), los grupos y los temas no llevan número, y «Ver más» trae los que
    siguen. Al buscar, lo que todavía no se trajo aparece aparte, en «De más
    atrás, lo que más se parece».
  - **Vacía**, dice qué pasa («Lo que me contás en Productividad o en Memoria lo
    voy guardando…») y ofrece tres comienzos de frase como botones chicos
    («Cumplo años el…»; nunca filas ni comillas, que son de los recuerdos) que
    abren una charla fija en Productividad con el comienzo escrito: no se manda
    hasta completarlo. El abanico vacío va sin acción. Con menos de seis
    recuerdos, los comienzos van debajo de la lista, fuera de ella. En pausa, no
    invita.
  - **Rincón:** filtros (Todo, Hechos, Momentos, Costumbres); en el celular van
    sobre la red. **Pila:** recuerdos recientes, salvo lo que ya está en la
    tarjeta (el elegido y sus vinculados); tocar una carta abre su hoja sin
    cambiar el elegido. En la franja de atrás, solo el cuándo. La carta de
    adelante no lleva bajada. **Abanico:** temas.
- **Vos — cuenta y preferencias.** Cabecera de marca. Con `.duo`, en dos
  columnas: a la izquierda, Cuenta y seguridad, Preferencias y Avisos; al
  costado, Datos y privacidad, Plan y Ayuda. En una columna van en ese mismo
  orden.
  - **Cuenta y seguridad:** cómo te llamo, mail y contraseña (cambiarla cierra
    las otras sesiones) y tu sesión, con cerrar esta o las de otros
    dispositivos.
  - **Preferencias:** tema Marfil / Noche / sistema, tamaño de texto, leer las
    respuestas y manos libres. Lo que se toca poco (contraste, movimiento,
    velocidad de la voz y razonamiento) va plegado. Se aplican en el momento y
    quedan en la cuenta.
  - **Avisos** (`/tu#avisos`): «Avisos en este dispositivo» lee el permiso y la
    suscripción reales del navegador, nunca un valor guardado; prenderlo pide el
    permiso en el mismo toque y, mientras pide, el interruptor no responde pero
    conserva el foco. Su bajada dice el estado («Para que te lleguen aunque
    Ynara esté cerrada.» apagado, «Te llegan aunque Ynara esté cerrada.»
    prendido) y, prendido, lleva debajo «Mandar uno de prueba». Recordatorios (a
    la hora), Eventos (cuánto antes se elige; de fábrica, 10 minutos) y Resumen
    de la mañana (la hora se elige; de fábrica, 8:30) son de la cuenta y
    aparecen solo con el general prendido. La opción de instalar la app también
    va en este grupo.
  - **Sin avisos posibles.** Si el navegador no puede, en iPhone sin instalar
    (con «Cómo», que abre los pasos), con el permiso bloqueado («Se permiten
    desde los ajustes del sitio.») o con el servidor sin claves, la fila general
    dice por qué y no hay interruptores. Un aviso se promete («te aviso») solo
    si este dispositivo lo va a recibir.
  - **El aviso** de un recordatorio lleva de título el texto del recordatorio y
    de cuerpo «Recordatorio · 19:34», con dos botones, «Hecho» y «En 10
    minutos», que se resuelven sin abrir la app (si no se puede, el toque abre
    Ynara). El de un evento no lleva botones: «En 10 minutos · 16:00 · Aula 3».
    Ícono: `icon-192`; insignia: `/icons/badge-96.png`, el isotipo en blanco
    sobre transparente, que Android pinta en la barra de estado.
  - **Datos y privacidad:** pausar la memoria, cuánto se guarda lo sensible,
    Google Calendar, exportar y la política, todo a la vista. **Plan**
    (`/tu#plan`): el plan y el uso del día. **Ayuda:** la guía de uso y las
    preguntas.
  - **Lo que borra va al final**, a todo el ancho y lejos del resto: «Borrar tu
    memoria o tu cuenta».
  - **Rincón:** no lleva. **Pila:** lo tuyo en Ynara. **Abanico:** el del marco,
    «Lo que guardo».
- **Bienvenida — el póster del territorio.** Ondas detrás, del lado opuesto al
  texto; en el celular, solo en los pasos cortos, con la tarjeta abajo. En el
  marco, una columna medida del ancho del botón de Google (`min(25rem, 400px)`)
  en la mitad izquierda, con la marca y el paso arriba; todos los pasos arrancan
  a la misma altura (la del alta, centrada) y el cierre va al pie. Titulares de
  los pósters de la guía: «Pensar mejor, recordar siempre.» en Marfil y «Orden
  que te acompaña.» en Noche.
  - **Tres pasos**, con «Paso 1 de 3» arriba: la cuenta, «¿Cómo te llamo?» y
    «¿Con qué te puedo ayudar?» (los modos, en casillas; al menos una). Orden
    del primero: titular → título → campos → acción de ancho completo → «o» y
    Google → aviso de privacidad → cambio a iniciar sesión.
  - **Lo primero.** Con la cuenta ya guardada y sin contador, «¿Qué no te podés
    olvidar esta semana?»: un campo con ejemplos que lo completan. Antes de
    aceptar dice qué va a anotar: un recordatorio si hay día u hora, un
    pendiente si no. «Anotarlo» o «Ahora no».
  - **El cierre:** «Listo, te estoy esperando.» Si algo quedó anotado, lo dice y
    ofrece «Ir a Hoy»; si no, pasa solo.
  - Lo demás se pregunta después, en «Contame de vos», que se abre desde Hoy o
    desde Vos. La guía de uso no va acá.
- **Guía de uso — cuatro pantallas, una idea cada una, y la prueba al lado.** Se
  abre desde Vos, grupo «Ayuda», y desde el rincón de Hoy, siempre con «Cómo
  usar Ynara»: «Hablame como quieras», «Ordeno tu día», «Me acuerdo de vos» y
  «Tenés modos».
  - **Dónde.** Desde 900 px, en un **diálogo ancho** (el modal del kit a 64rem,
    con la cruz arriba; la hoja lateral de 440 px no le deja lugar a la
    miniatura), a dos columnas: a la izquierda el texto, con las rayitas y la
    acción debajo, siempre en el mismo lugar; a la derecha la miniatura, con su
    pieza extra. El título de cada pantalla va en subtítulo y, debajo de la
    bajada, dos citas más («Más para decirme»), en texto: sin relleno ni marca
    de modo, porque no se tocan (no hay chat acá). En el celular, en la hoja que
    sube, con el título de cada pantalla al tamaño del texto y la miniatura
    arriba, corta (lo esencial: sin el aviso, una sola fila de Memoria, el
    selector sin los ejemplos salvo el elegido).
  - **La miniatura.** Cada pantalla lleva una frase como título, una bajada y
    una miniatura: el momento real de la app que la frase promete, hecho con las
    clases de esa pantalla (la burbuja propia del chat y la respuesta sin
    burbuja, con la esfera de la voz como quien contesta, y el campo con la voz
    a un toque; el hilo de Agenda en orden y el aviso «Recordatorio · 18:00» con
    «Hecho» y «En 10 minutos»; las filas de Memoria sobre Noche con «Corregir» y
    «Olvidar»; el selector de modo con un ejemplo por modo), nunca una captura:
    sigue a Marfil, a Noche y al tamaño de letra. La miniatura es ilustración
    (`aria-hidden`); el ejemplo se dice en el texto para el lector.
  - **Qué promete.** Solo lo que la app hace hoy: los avisos «si los prendés»,
    nunca «te aviso»; agenda y recordatorios son de Productividad, y la última
    pantalla lo dice.
  - **Movimiento.** Las cuatro van apiladas en la misma celda (el alto es el de
    la más larga y nada salta); la que se va se funde y, recién entonces, llega
    la otra: el texto se funde y la miniatura se arma de a una pieza con
    `--rise-y`, a dos escalones de `--stagger` (primero lo que dijiste, después
    lo que pasa), también la primera al aparecer; con teclado o con menos
    movimiento, quieta.
  - **Controles.** Rayitas (pestañas: una parada de Tab, flechas adentro; la
    inactiva en la tinta al 55 %, ≥ 3:1, y 44 × 44 con el dedo) y una acción:
    «Siguiente», «Listo» en la última. Escape o la cruz la cierran.

Cada pantalla diseña su vacío (cuenta nueva), cargando, error y deshabilitado.

### 8.1 Momentos de identidad

Un momento por pantalla, siempre los mismos. El cromo del marco (la insignia,
el marcador del riel, el chip primario del rincón y, desde 1320 px, la carta de
adelante de la pila) lleva la marca en todas las pantallas y no cuenta como
momento:

| Pantalla | Momento |
|---|---|
| Hoy | «Lo próximo» como superficie de marca (con la cuenta regresiva en `--fs-title`); con la columna derecha, es la carta de adelante de la pila y no se repite en el panel. En el marco, el territorio al pie del panel, en el aire que deja libre el día |
| Agenda | El día elegido (Día) o el de hoy (Semana y Mes) en el tinte; la trama detrás (en el marco, a todo el panel) |
| Chat | El inicio con el territorio al pie; el tinte en la burbuja propia y en enviar |
| Voz | La esfera en el tinte del modo, con la marea adentro y el diamante blanco, sobre fondo liso |
| Memoria | La red sobre Noche profunda (§9.5) |
| Vos | La cabecera como superficie de marca, con la insignia del póster (el isotipo dentro de un cuadrado redondeado de contorno blanco) |
| Bienvenida | El póster del territorio |

Las hojas de un evento y de un recuerdo suman su portada (§7.7.3): es un momento
más, encima de una pantalla que quedó atrás del velo.

La **bifurcación** (la Y) marca lo que se ramifica: una charla que salió de
otra, un recuerdo vinculado.

---

## 9. La firma: el diamante, la red y la identidad

Fuente de la identidad: [`docs/brand/Ynara-Universo-de-Marca.html`](./docs/brand/Ynara-Universo-de-Marca.html).
Las texturas son copias de sus SVG, sin editar a mano.

### 9.1 El diamante con estados

Un solo elemento firma, usado siempre igual: **el diamante**. Está donde está
Ynara — en la muesca y en el centro de la barra, marca el «ahora» en el hilo del
día, es el botón de voz, piensa cuando piensa y, **junto con los nodos, es lo
único que lleva el color del modo** (`--mode-vis`). Lo demás que lleva modo
usa el tinte (§2.4).

`YnaraDiamond`: una caja de `--size` (28 px por defecto; 38 en la barra) con
halo, dos anillos y el núcleo (34 % de la caja, radio 22 %, rotado 45°, en
`--mode-vis`). Cada estado mueve una sola propiedad:

| Estado | Qué hace |
|---|---|
| `idle` | Respira: el núcleo a 1.08 y el halo a .85, ciclo de 5,2 s |
| `rest` | Quieto, halo a .3 (cuando hay otro diamante vivo en pantalla) |
| `listening` | Dos anillos que crecen y se encienden con el nivel de la voz, sin salir de la caja |
| `thinking` | Gira de a un cuarto de vuelta con smooth, ciclo de 1,1 s |
| `speaking` | Late con la palabra (núcleo hasta 1.35 con el nivel); sin nivel, late solo |

Más el estado **interrumpido** de la voz (§12).

En la voz, el diamante va blanco al centro de la esfera y queda en su estado
con el nivel fijo en 0, sin anillos que crecen ni núcleo que late. El volumen
real (el del micrófono de la toma, con un analizador sobre el mismo stream, y el
de la envolvente del audio de la respuesta) lo llevan el aura al escuchar y la
esfera al hablar.

Como marca quieta, sin halo ni estados, sirve en dos lugares más: señala el evento
abierto en «Ese día» y, de a cinco, dice qué tan presente tiene Ynara una costumbre
(los llenos), siempre con la frase al lado.

### 9.2 El fondo vivo

Segundo plano, casi invisible: la **red de memoria** (nodos y vínculos) como
fondo que reacciona apenas al cursor. Reglas: detrás del contenido
(`aria-hidden`, sin eventos), baja opacidad, pausa cuando la pestaña no está
visible, un solo frame bajo menos movimiento, GPU-friendly.

**Autoría visible**: lo que la persona dijo va en tinta plena y nodo lleno; lo
que Ynara infirió, en tinta suave y nodo hueco, hasta que la persona lo
confirma.

### 9.3 Superficie de marca

El póster tipográfico de la guía hecho componente (`BrandSurface`): fondo
`--grad-brand` en el tinte del modo, letras blancas, ondas blancas muy suaves.

- Radio `--r-brand` (24 px), `--elev-2`, `isolation: isolate`.
- Adentro: títulos y texto en `--on-brand`; secundario, metadatos y `time` en
  `--on-brand-soft`; filetes en `--on-brand-rule`.
- El botón principal se invierte: fondo blanco, texto `--tint`. El secundario,
  contorno `--on-brand-rule` y texto blanco. El foco, contorno blanco.
- Campos adentro: filete `--on-brand-rule`, radio de pastilla, texto en
  `--on-brand`; capa blanca ≤ .10 y placeholder en `--on-brand` pleno (§2.8).
- Las ondas (`.waves-luz`) se desvanecen hacia el lado del texto y nunca pasan
  por debajo de él (§2.8).
- Cambia de tinte con un fundido al cambiar de modo.

### 9.4 Texturas

| Textura | Archivo | Cómo se pinta | Dónde |
|---|---|---|---|
| **Territorio** (ondas con nodos y destellos) | `territorio-claro.svg`, `territorio-noche.svg` | Capa absoluta; la versión sigue al tema. Sobre la superficie de marca, como máscara de blanco .6 a opacidad .55 (`.waves-luz`). Fuera de ella, desvanecida en sus cuatro bordes con máscara (nunca un corte recto). **Al pie** (`<Waves floor />`, solo en el marco): va en el flujo, después del contenido, sangra hasta los bordes del panel y se desvanece hacia arriba | Bienvenida, superficies de marca, afuera del marco en escritorio (.45 Marfil, .5 Noche). Al pie, a .85 en Marfil y a 1 en Noche: Hoy y el inicio del chat |
| **Trama «Continuidad»** (flujo paralelo) | `trama.svg` | Máscara sobre `currentColor`, opacidad .22 por defecto | El día de la Agenda: en `--tint` a .07 (Marfil) o lavanda a .12 (Noche), detrás del hilo. En el marco es el telón del panel: a todo el ancho, al pie, a .10 (Marfil) o .14 (Noche) |
| **Campo de nodos** | `campo-nodos.svg` | Máscara sobre `currentColor`, opacidad .35 por defecto | Sin pantalla que lo use hoy (el territorio ya trae sus nodos); queda en el kit |
| **Red de memoria** (nodos y vínculos con diamantes violeta) | `red.svg`, `red-noche.svg` | Fondo en mosaico de 320 px (dispersa 410 px, densa 186 px), opacidad .5; la versión de Noche en Noche | Memoria en el celular (a .1–.16, desvanecida hacia el centro). En el marco no va: la red real sobre Noche profunda ya es el momento de marca |

Las texturas son capas `aria-hidden`, sin eventos y quietas. Una sola textura
por bloque.

**En el marco la textura es de la pantalla entera, no de un rincón.** Hay dos
formas, según cuánto pese la textura:

- **Telón del panel** (`.y-panel::before`): fijo detrás del contenido, no
  scrollea. Solo para texturas que aguantan texto encima: la trama (líneas
  finas a .10–.14). Memoria no lleva telón.
- **Territorio al pie**: el territorio (a .85 en Marfil, a 1 en Noche) no aguanta texto encima (la tinta
  suave y el azul de texto bajan a 3:1 sobre sus ondas más oscuras; para pasar
  AA habría que bajarlo a .30). Por eso no es un telón: ocupa el aire libre
  debajo del contenido. Con el día liviano es un paisaje de medio panel; cuando
  el contenido llena el panel queda solo su pie, al final del scroll. El dibujo
  va anclado abajo y a escala del ancho, así el alto libre lo descubre más o
  menos sin estirarlo.

### 9.5 Noche profunda

Memoria vive sobre `--grad-noche` sea cual sea el tema: en móvil como una banda
de marca (`--r-brand`), en el marco como el panel entero. Adentro valen los
colores de Noche (tinta clara, nodos claros, `--accent-text` `#A9B9E6`, el
secundario a .74) y una esquina se enciende con el tinte del modo. En el tema
Noche la base baja a `#141A29` y suma la niebla violeta de abajo. Ni el azul de
texto ni el secundario se apoyan en el pico de la esquina encendida; si algo de
texto cae ahí, el tinte no pasa del 35 % en Marfil ni del 55 % en Noche, sin
capa blanca encima (§2.8).

---

## 10. Iconografía

Set propio con el ADN de la marca: **trazo uniforme de 1.5 px** reales junto a
texto regular, a cualquier tamaño (`vector-effect: non-scaling-stroke`), con el
diamante como acento. Contorno por defecto, relleno suave en la sección
activa. Fallback Lucide solo para utilitarios que el set no cubra, mismo grosor.
❌ Nunca emojis. La flecha del set es para mandar y para abrir algo desde el chat;
sin flechas pegadas a los demás enlaces.

---

## 11. Logo

### 11.1 Uso correcto

- **El diamante del isotipo, en la versión a color, es violeta** (decisión
  LOGO-01). El juego único de logo (isotipo, horizontal y vertical; color, una
  tinta y negativo) se construye sobre esa base.
- **Variante por fondo**: a color sobre claro/neutro; **mono-light**
  (`#F3F0EA`) sobre Noche o fondos de marca; **mono-dark** (`#242C3F`) sobre
  claro cuando se quiere mono; avatar (cuadrado redondeado) solo como
  app-icon, nunca inline en un lockup. En la insignia del riel y en las
  superficies de marca, el isotipo va en blanco.
- **Lockup símbolo + wordmark** con baseline compartida (los pies de la Y caen
  sobre la baseline del texto), nunca centrado a mano. Los lockups salen de
  [`docs/brand/logos/`](./docs/brand/logos/README.md): «Ynara» en Space
  Grotesk 600 pasado a trazos y, entre el isotipo y el nombre, el ancho del
  tronco de la Y. En código se usa el componente del logo, nunca isotipo +
  texto armados a mano.
- **Clear-space**: la unidad es el tronco de la Y (el mismo aire que separa
  el isotipo del nombre, ≈ 0,2 × el alto del símbolo). En las piezas de marca
  (póster, deck, redes, impresos), aire mínimo alrededor ≥ un tronco; en el
  cromo de la interfaz (cabecera, barra lateral, panel), ≥ medio.
- **Contraste**: jamás el símbolo a color sobre Noche — ahí va mono-light.

---

## 12. Interfaz de un asistente con memoria

- **La memoria se muestra cuando se usa.** Si una respuesta usó recuerdos, lo
  dice en una línea plegada («Tenía a mano 2 recuerdos») que se abre con
  fecha y acceso a corregir u olvidar. Nunca una fila de chips en cada mensaje
  ni la cita repetida en el texto.
- **Razonamiento y herramientas** plegados por defecto: el diamante en
  `thinking` con el paso en curso («Buscando en tu agenda»); una tarjeta por
  acción, con su estado y deshacer.
- **La voz tiene cinco estados**, y en cada uno manda una sola pieza: en
  espera (quieta; el diamante respira), escuchando (el aura se abre con el
  volumen real de la persona), pensando (gira la marea; el diamante queda quieto), hablando (la esfera
  late con el volumen real de la respuesta; el aura queda abierta y solo se
  enciende apenas) e
  interrumpida (el diamante se pliega en una línea). Sin permiso, con error o
  sin grabación, la esfera queda apagada (desaturada, sin aura) y el texto dice qué pasa en una línea, con una salida concreta abajo que no repite el botón «Escribir en el chat».
- **Guardar algo es un momento raro**: la primera vez de la sesión, el dato
  viaja como diamante hasta Memoria. Después, silencio.
- **Lo sensible se rotula**: «Sensible · se borra a los N días»; en su hoja, «Sensible»
  y la fecha: «Se borra solo después del 26 de enero» (cuenta desde que se guardó). Ahí
  va solo: sin temas, sin recuerdos cercanos y sin «Charlar», y tampoco aparece entre
  los cercanos de otro ni entre los vinculados de la tarjeta.
- **Lo que Ynara infiere de la persona no se rotula.** Los temas de un recuerdo se muestran; el tono, la emoción o el ánimo que el resumen le atribuye, no. En un recuerdo sensible, tampoco los temas.
- Siempre diseñados: vacío, cargando, error y deshabilitado. El texto muy
  largo no rompe nada (`min-width: 0`).

---

## 13. Anti-patterns

❌ hex hardcodeado (siempre token) · ❌ Space Grotesk en body · ❌ animar
`width/height/top/left` · ❌ `transition: all` · ❌ `outline: none` sin
reemplazo · ❌ sombra + borde a la vez · ❌ disabled sin explicación · ❌ toast
para error de form (va inline) · ❌ loops fuera de los que nombra §6.2 · ❌ texto blanco
sobre `--m-*` · ❌ curvas o duraciones fuera de los pares del §6.1 · ❌ texto
encima de las ondas.

Vicios que delatan una interfaz genérica (prohibidos): rótulo chico que repite
la navegación · una palabra acentuada en cada titular (el acento queda para el
nombre de la persona y el lema) · índices 01/02/03 · cifra gigante con rótulo
(la única cifra grande es la cuenta regresiva de «Lo próximo», en
`--fs-title`) · grillas de tarjetas idénticas · texto en degradado · vidrio
decorativo · borde lateral de color · monoespaciada como disfraz técnico ·
puntos de estado que laten · cursor que parpadea de adorno · el mismo «aparece
desde abajo» copiado en cuatro o más componentes (hay uno solo, compartido) ·
escalonado en más de una lista por pantalla · gradiente en cada botón.

---

## 14. Migración v5 → v6 (deltas)

| Área | v5 | v6 (la demo de diciembre) | Tipo |
|---|---|---|---|
| Tema por defecto | Noche | **Marfil** en la web (Noche y sistema siguen) | reemplaza |
| Disciplina de gradiente | solo fondo vivo, logo y halo | **lista cerrada** (§2.6): suma superficie de marca, pila, chip primario, riel, insignia, Memoria, velo | amplía |
| Color de modo | un color, solo diamante y nodos | **dos trabajos**: `--m-*` en diamante y nodos; `--tint-*` (fijo, AA con blanco) en superficies de marca y acentos | amplía |
| Paleta | stops de la guía en texto | tokens `--c-*` y `--c-profundo` | define |
| Contraste | AA (AAA en títulos y CTA) | AA con **tabla medida** (§2.8); se saca el «AAA en CTA» (el botón da 6,70) | corrige |
| Identidad | red de memoria de fondo | superficies de marca, territorio, trama, campo de nodos, red, Noche profunda; un momento por pantalla (§8.1, §9) | agrega |
| Movimiento | 150/200/300/500 + 2 curvas; sin keyframes; sin rebote | **tres resortes `linear()` + ease-out en pares** (§6.1); keyframes solo para entradas únicas y el diamante; rebote de 3,8 % en snappy y 18 % solo en el tilde; gentle de 600 ms | reemplaza |
| Profundidad | sombra en capas con filete de 1 px | `--elev-1/2/3/focus` con filete de 0,5 px y luz arriba en Noche; vidrio funcional; grano (§4.3–§4.5) | reemplaza |
| Velo | — | `.fade-floor` bajo todo campo flotante (§4.6) | agrega |
| Estructura de escritorio | barra lateral de 232 px con nombres, «Recientes», buscar y modo | **marco de paneles**: riel de 72 px con insignia, muesca con el diamante, rincón, columna derecha con pila y abanico (§7.3) | reemplaza |
| Cortes | un umbral: 900 px | **900 / 1006 / 1320** (+ ajuste del rincón a 1005) | amplía |
| Columna | 560 px en toda la app | 560 en móvil; `.duo` desde 1006; `--col-chat` en el marco; desde 1600 px todo crece (§7.1) | amplía |
| Radios | uno: 12 px (+ pill) | por nivel: 12 / 20 / 24 / 28 / 36 / pill (§4.2) | amplía |
| Modo | fila en la barra lateral o bandeja | **selector dentro del campo** (global y compositor); «Auto» con diamante hueco | reemplaza |
| Buscar | fila en la barra lateral; en móvil, escribiéndole a Ynara | **paleta ⌘K** desde la lupa o la búsqueda de la columna | reemplaza |
| Diamante | late cuando piensa | **cinco estados** como componente (§9.1) | define |
| Componentes | — | pila, abanico, rincón, `BrandSurface`, `YnaraDiamond`, hojas con arrastre, avisos apilados (§7.7) | agrega |
| Memoria usada | «Usé N recuerdos» (la demo también) | «Tenía a mano N recuerdos» (la app) | renombra |
| Voz | diamante y frase | **la esfera** en el tinte del modo sobre fondo liso (marea adentro, diamante blanco, aura), que se mueve con el volumen real; el diamante viaja desde la muesca | reemplaza |
| Bienvenida | — | póster del territorio con los titulares de la guía | define |
| Sección personal | «Vos» | «Vos» en la app (la demo dice «Tú»; no se toma de ahí) | conserva |
| Tipografía, espacios, densidad, iconografía, logo | — | iguales, con los ajustes nombrados en §3 y §5 | conserva |
| Numeración | §1–§15 | el primer nivel queda igual; lo nuevo entra como subsecciones y las subsecciones cambian | conserva |

Lo que v6 **no toca**: el backend, la memoria, la config de modos
(`ynara.config.json`), ni ninguna regla del `AGENTS.md`. La implementación en
`apps/web` se hace por PRs propios (tokens y componentes → pantallas), cada uno
contra este doc, detrás de un interruptor. `apps/mobile` no se rediseña en esta
versión.

---

## 15. Referencias

- [`docs/prototypes/demo/`](./docs/prototypes/demo/) — el prototipo navegable,
  fuente de esta versión. `css/tokens.css` es el origen de los tokens de los
  §2–§6 (no un espejo: no define `--r-brand`, que en la demo es solo un valor
  de respaldo, ni `--col-chat`, y conserva tokens viejos como `--t`,
  `--t-screen` y los alias `--fs-sm` / `--fs-xs`); `css/app.css` es el origen
  de los §4, §7 y §9; los estilos por pantalla están en `css/hoy-agenda.css`,
  `css/chat-voz.css` y `css/memoria-tu.css`, y las texturas, en `assets/`.

  **Dónde la app manda sobre la demo.** La demo es la fuente del diseño, no de
  los textos ni de todos los valores. Lo que sigue es de la app y no se toma de
  la demo:
  - La demo dice «Tú»; la app usa «Vos».
  - La demo dice «Usé N recuerdos»; la app dice «Tenía a mano N recuerdos».
  - Filete en Marfil `.12` (la demo usa `.10`) y filete marcado en Noche `.18`
    (la demo, `.20`).
  - Error en Noche `#FF8F8F` (la demo, `#ff8585`) y en Marfil `#B03226` (la
    demo, `#C0392B`, que falla sobre el canal, §2.8).
  - El azul presionado `#1F3C75` sale de `globals.css`; la demo no lo define.
  - Los rótulos de las pestañas van a 11 px (la demo, 12 px) y `--col-chat`, a
    768 px (la demo, 760 px).
  - El `README.md` de la demo describe una dirección anterior (Noche por
    defecto, mayúsculas espaciadas, el acento Alba): es histórico.
- [`.claude/skills/ynara-interfaz/SKILL.md`](./.claude/skills/ynara-interfaz/SKILL.md)
  — reglas operativas para diseñar con este sistema (este doc gana).
- [`apps/web/src/app/globals.css`](./apps/web/src/app/globals.css) — tokens
  reales de la app web.
- [`docs/brand/Ynara-Universo-de-Marca.html`](./docs/brand/Ynara-Universo-de-Marca.html)
  — guía de identidad visual 2026 (paleta, sistema gráfico, texturas, pósters,
  logo).
- [`IDENTITY.md`](./IDENTITY.md) — ADN de marca.
- [`docs/product/TONE-OF-VOICE.md`](./docs/product/TONE-OF-VOICE.md) — voz por
  modo.
