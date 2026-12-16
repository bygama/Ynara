---
name: ynara-interfaz
description: Reglas para diseñar o tocar cualquier pantalla de Ynara (demo o app). Usar SIEMPRE antes de escribir UI, CSS, animaciones o textos de interfaz de Ynara, y al revisar una pantalla existente. Triggers - "pantalla", "diseño", "demo", "interfaz", "minimalista", "animación", "micro interacción", "marca".
---

# Ynara · interfaz

Ynara es «tecnología que se siente como pensar»: una compañía cognitiva diaria.
Su mundo visual es **claro, editorial y sereno**, «calma con alma». Lo contrario
del cliché tecnológico (negro, neón, tablero lleno).

Fuentes de verdad (leerlas si hay duda, ganan sobre este archivo):
`DESIGN.md` (v6), `IDENTITY.md`, `docs/product/TONE-OF-VOICE.md`,
`docs/brand/Ynara-Universo-de-Marca.html`, `apps/web/src/app/globals.css`.
La referencia viva es la demo, `docs/prototypes/demo/`.

## 1. Marca: lo que no se negocia

- **Tema por defecto: Marfil**: lienzo `#FAF9F5`, superficie `#FFFFFF`, suave `#F3F0EA`,
  tinta Noche `#242C3F` (títulos `#1B2233`). El oscuro es **Noche** `#242C3F`, nunca negro.
  La persona elige Marfil, Noche o sistema.
- **Un solo acento: Azul `#2F5AA6`** (hover `#26498A`). Acciones, foco y enlaces. El botón
  principal es plano. En Noche, el azul como texto es `#A9B9E6`.
- **Modos, dos trabajos distintos** (`DESIGN.md` §2.4):
  - **Color de modo** (`--m-*`, aclarado en Noche): solo el diamante y los nodos.
    Productividad `#2F5AA6` · Estudio `#434A82` · Bienestar `#8165A3` · Vida `#5C6FB3` · Memoria `#565F81`.
  - **Tinte** (`--tint-*`, fijo en los dos temas, blanco AA encima): superficies de marca y
    acentos de la charla. Productividad `#2F5AA6` · Estudio `#434A82` · Bienestar `#6E5893` ·
    Vida `#5160A0` · Memoria `#565F81`.
  - **Nunca texto blanco sobre `--m-*`**: en Noche da 2,3–2,8:1.
- **No existen** en la marca: ámbar, verde, jade, negro puro, blanco puro de lienzo.
- **Tipografías:** Space Grotesk (títulos, 600) y DM Sans (todo lo demás). Nunca otra familia.
  Nunca Space Grotesk en texto corrido.
- **Elementos propios** (los únicos adornos permitidos):
  **Diamante** = presencia de Ynara · **Nodo** = una idea o recuerdo · **Vínculo** = hilo entre dos nodos ·
  **Bifurcación** = la Y. Y sus texturas: red de memoria, trama «Continuidad», campo de nodos, territorio.
- **Degradados: lista cerrada** (`DESIGN.md` §2.6): `--grad-brand` (superficie de marca, carta de
  adelante de la pila, chip primario, marcador del riel, ícono de acción, la esfera de la voz), `--grad-isotipo`
  (insignia y logo), `--grad-noche` (Memoria), el halo del diamante, el velo y el fondo vivo.
  Nunca texto, bordes ni el botón principal común en degradado.
- **Voz:** rioplatense, voseo, frases cortas, sin tics de chatbot, sin emojis, sin meta-relato.
  «Listo, agendado mañana 19 hs.» Los vacíos invitan a actuar.

## 2. Densidad: límites que se pueden contar

Antes de dar por terminada una pantalla, contar. Si se pasa, sacar, no achicar.

| Qué | Límite |
|---|---|
| Columna de contenido | una en móvil (560 px, 45–70 caracteres); en el marco, `.duo` desde 1006 px o la columna ancha del chat |
| Tamaños de texto por pantalla | 3 (título, texto, chico). Hojas, voz y cartas suman uno: `--fs-sub` |
| Pesos | 2 (400 y 600) |
| Colores con significado | tinta + azul + color del modo |
| Acción principal | 1 por pantalla |
| Momentos de marca | 1 por pantalla (`DESIGN.md` §8.1); el cromo del marco (insignia, marcador del riel, chip primario, carta de adelante de la pila) no cuenta |
| Bloques por pantalla sin scroll | 5 como mucho (título cuenta) |
| Niveles de revelado | 2: lo frecuente a la vista, el resto en una hoja |
| Fila de lista | marca + título + un dato. Lo demás va en la hoja |
| Bloque de grilla | nodo + título + hora |
| Filetes | solo entre filas de una misma lista; los bloques se separan con aire |
| Espacios | 4 · 8 · 16 · 24 · 40 · 64, nada intermedio |
| Radios | 12 (inputs, filas) · 20 (abanico, modal) · 24 (marca, pila) · 28 (paneles) · 36 (marco) · pill |
| Zona de toque | 44 px en móvil y táctil, 24 px mínimo en escritorio, sin huecos muertos entre filas |

El chat usa `--col-chat` (768 px) en el marco; la prosa de la respuesta igual se corta en
`--measure-prose` (62ch, `DESIGN.md` §4.1).

Prohibido: índices 01/02, rótulos en mayúsculas espaciadas, relojes y contadores
decorativos, dos columnas de prosa, tarjetas dentro de tarjetas, texto de ayuda
permanente (va en el vacío o en el primer uso), un mismo dato dos veces en pantalla
(con la columna derecha, lo que está en la pila no se repite en el panel).

## 3. Interacción

- **Un solo sistema de movimiento, siempre de a pares** (duración + curva):
  `--d-snappy` + `--spring-snappy` (presión, toggles, avisos) · `--d-smooth` + `--spring-smooth`
  (hojas, marcadores, muesca, pila, abanico, tinte) · `--d-gentle` + `--spring-gentle` (entradas de
  pantalla, titulares) · `--d-fade` + `--ease-out` (fundidos) · `--d-exit` + `--ease-out` (salidas) ·
  `--d-fast` (hover y color) · `--d-pop` + `--spring-pop` solo para el círculo del tilde.
  Nadie inventa curvas ni duraciones.
- **Presión táctil**: todo control baja a `scale(.97)` (filas anchas `.985`) vía la propiedad
  `scale`, y vuelve con snappy. Nadie declara `:active { transform: scale() }`.
- **Respuesta en menos de 100 ms**: estado apretado al bajar el dedo, cambio optimista, deshacer en el aviso.
- **El movimiento es `transform`, `opacity`, `scale`, `rotate` y `translate`.** Nunca `transition: all`,
  ni ancho, alto o posición. El color puede cambiar con una transición de 150 ms.
- **Lo que responde a la persona va con transición** (interrumpible). Keyframes solo para entradas
  únicas (`--rise`, `--fade-in`) y los estados del diamante.
- **Loops: solo el diamante** (respira, piensa, habla) y la marea de la esfera de la voz (gira lenta al pensar, con la voz al hablar). Nada más late ni gira sin fin.
- **No se anima:** lo que se dispara con teclado, la paleta de comandos, agregar o tachar en una lista más allá del propio tilde, lo que se usa decenas de veces por día. El cambio de tema es un fundido de pantalla y nada más.
- **Una sola cosa se mueve por estado.**
- **Cambiar de pantalla:** el marco, el riel, la barra y el campo no se reconstruyen ni se funden; solo entra el contenido (fundido escalonado de 35 ms, 6 elementos como mucho).
- **Continuidad:** lo que pasa de un lugar a otro (un nodo a su hoja, el diamante a la voz) viaja con View Transitions; sin soporte o con menos movimiento, no se anima.
- **Entradas** desde escala ≥ .96 y con origen en lo que las disparó. Nunca desde 0.
- **Nada de saltos de layout**: no cambiar el peso en hover, reservar el alto de lo que va a aparecer.
- Hover solo dentro de `@media (hover: hover) and (pointer: fine)`. Foco visible: contorno de 2 px en `--accent-text` (blanco sobre marca, `Highlight` en `forced-colors`). Menos movimiento lleva todo al estado final sin animar.
- **El deleite se gasta en momentos raros**: la primera vez, guardar un recuerdo, abrir la voz, cerrar el último pendiente del día. El camino diario es silencioso.

## 4. Cómo se nota la marca

Un solo elemento firma, usado siempre igual: **el diamante**.
Está donde está Ynara: en la muesca y en el centro de la barra, marca el «ahora» en el
hilo del día, es el botón de voz, piensa cuando piensa. Tiene estados (`idle`, `rest`,
`listening`, `thinking`, `speaking`) y cada uno mueve una sola propiedad.

La **identidad entera se usa en pocos lugares**, uno por pantalla (el cromo del marco no
cuenta): «Lo próximo» en superficie de marca, la voz como una esfera en el tinte del modo (marea adentro, diamante blanco) sobre fondo liso,
Memoria sobre Noche profunda, la cabecera de Vos, la bienvenida como póster del
territorio. Texturas quietas: en el marco son de la pantalla entera, no de un rincón.
La trama (Agenda) es el telón del panel, tenue, y aguanta texto encima; Memoria no
lleva telón en el marco (la red real ya es el momento de marca). El territorio (Hoy, inicio del chat) va al pie, en el aire libre debajo del
contenido, y **nunca debajo del texto** (`DESIGN.md` §9.4).

**Superficie de marca**: `--grad-brand` en el tinte, letras blancas (`--on-brand`),
secundario en `--on-brand-soft`. Las ondas se desvanecen hacia el lado del texto y **no pasan
por debajo de él**. Un campo adentro lleva una capa blanca de .10 como mucho y el placeholder en
blanco pleno: los valores de la demo (capa .14, placeholder .85) fallan, el texto en vida y
bienestar y el placeholder en 4 de los 5 modos (contrastes medidos en `DESIGN.md` §2.8).
En Memoria, ni el azul de texto ni el secundario se apoyan en el pico de la esquina encendida
(tinte ≤ 35 % en Marfil y ≤ 55 % en Noche si algo de texto cae ahí, sin capa blanca encima).
En el abanico escalonado el subtítulo va en `--ink`, no en `--ink-soft`.

El **hilo**: toda secuencia en el tiempo (el día de Hoy, la vista Día de la
Agenda, la semana en el celular) se dibuja como un vínculo vertical con nodos. Es
la gramática de la marca aplicada a los datos. Las grillas de Semana y Mes de la
Agenda conservan el nodo del modo en cada evento y el diamante en el ahora; el
bloque va en el tinte mezclado con la superficie, con texto en tinta.

## 5. Antes de entregar

1. Contar contra la tabla de densidad en 375, 1024, 1440, 1920 y 2560 px.
2. Sacar una cosa más («mirarse al espejo y quitarse un accesorio»).
3. Recorrer con teclado. Probar Marfil y Noche, y movimiento reducido.
4. Medir el contraste de lo nuevo (texto sobre tinte, sobre mezclas, sobre Noche profunda) con los hex reales, no a ojo.
5. Pasar la pantalla por el agente `ynara-critico` (revisión separada de la autoría).

## 6. Pulido fino (pasada final, sí o no)

Sintetizado de las skills públicas de Jakub Krehel (make-interfaces-feel-better),
Emil Kowalski (emil-design-eng), Paul Bakaus (impeccable), Vercel (Web Interface
Guidelines) y Raphael Salaja (userinterface-wiki).

1. ¿La elevación se declara una sola vez? `--elev-*` (ya trae su filete de 0,5 px) **o** borde, nunca los dos («tarjeta fantasma»).
2. ¿Los radios anidados son concéntricos (externo = interno + relleno)?
3. ¿Los títulos usan `text-wrap: balance` y el texto `pretty`? ¿Las cifras que cambian, `tabular-nums`?
4. ¿El espacio sobre un título es mayor que el que tiene debajo?
5. ¿Cero `transition: all`? ¿Nada entra desde `scale(0)` (mínimo .96 + opacidad)?
6. ¿Las salidas son más rápidas que las entradas? ¿Lo que aparece nace desde lo que lo disparó?
7. ¿Lo que se usa 100 veces por día no anima, y lo raro sí puede deleitar? (filtro de frecuencia)
8. ¿El hover está detrás de `@media (hover: hover) and (pointer: fine)`?
9. ¿Con movimiento reducido todo llega al estado final sin animar?
10. ¿Cada control tiene foco visible y zona de toque de 44 px en móvil y táctil (24 mínimo en escritorio), sin solaparse?
11. ¿Están diseñados vacío, cargando, error y deshabilitado? ¿El texto muy largo no rompe nada (`min-width: 0`)?
12. ¿Las hojas usan `overscroll-behavior: contain` y los botones `touch-action: manipulation`?
13. ¿El navegador también está tematizado: selección, cursor de texto, barras de scroll, `theme-color`?
14. ¿Se usa `…` y comillas tipográficas, y espacio duro entre número y unidad?
15. ¿Se revisó alguna animación al 10 % de velocidad?
16. ¿Todo campo flotante tiene su velo (`.fade-floor`) y el contenido puede quedar entero arriba de él?

## 7. Vicios que delatan una interfaz genérica (prohibidos)

- Rótulo chico arriba del título cuando solo repite la navegación. Solo va si aporta un dato (la fecha), y debajo.
- Una palabra acentuada en cada titular. En Ynara el acento queda para el nombre de la persona y el lema.
- Índices 01/02/03, cifra gigante con rótulo (la única es la cuenta regresiva de «Lo próximo», en `--fs-title`), grillas de tarjetas idénticas, tarjetas dentro de tarjetas.
- Texto en degradado, gradiente en cada botón, vidrio decorativo (el vidrio es de la barra y la cabecera), borde lateral de color, monoespaciada como disfraz técnico, emojis como íconos.
- Puntos de estado que laten, cursor que parpadea de adorno, rebote en acciones de utilidad.
- El mismo «aparece desde abajo» copiado en varios componentes (hay uno solo, `--rise`); escalonado en más de una lista por pantalla.
- Flechas pegadas a los enlaces.

## 8. Interfaz de un asistente con memoria

Aprendido de ChatGPT, Claude, Granola, Family, Gemini y los componentes de IA de Vercel.

- **La memoria se muestra cuando se usa.** Si una respuesta usó recuerdos, lo dice en una línea plegada («Tenía a mano 2 recuerdos») que se abre con fecha y acceso a corregir u olvidar. Nunca una fila de chips en cada mensaje.
- **Autoría visible.** Lo que la persona dijo va en tinta plena y nodo lleno; lo que Ynara infirió, en tinta suave y nodo hueco, hasta que la persona lo confirma.
- **El día es finito.** Hoy muestra como mucho cinco pendientes y cierra con una línea. No es un feed.
- **Razonamiento y herramientas:** plegados por defecto; el diamante piensa con el paso en curso; una tarjeta por acción, con su estado y deshacer.
- **La voz tiene cinco estados** y en cada uno manda una pieza: en espera (quieta), escuchando (el aura con el volumen real de la persona), pensando (gira la marea), hablando (la esfera late con el volumen real de la respuesta) e interrumpida (el diamante se pliega). Apagada: desaturada, y el texto dice qué pasa.
- **Guardar algo es un momento raro:** la primera vez de la sesión, el dato viaja como diamante hasta Memoria. Después, silencio.
- El chat se queda pegado abajo; el botón para bajar aparece solo si la persona subió.

## 9. Ideas en cola (no implementadas)

Hoy en tres horizontes (ahora, después, más adelante) · voz dentro del hilo del chat con puntos clave ·
confirmación en una bandeja que cambia de alto por paso · hilo de luz en el borde mientras escucha ·
el botón «Recordar» que se transforma en «Recordado» · recorrer el tiempo en la red de memoria.

## 10. Estructura de aplicación (no de sitio)

Ynara es una aplicación integral: escritorio y móvil se ven bien los dos, con diferencias claras.
Tres cortes: **900 px** (móvil ↔ marco), **1006 px** (`.duo` en dos columnas), **1320 px**
(columna derecha con pila y abanico). Desde **1600 px** no cambia la estructura pero crece
todo (base de 17 px, columnas, rincón y campo), para que el panel no quede vacío. Detalle y
medidas en `DESIGN.md` §7.

| | Móvil (< 900 px) | Escritorio: el marco (≥ 900 px) |
|---|---|---|
| Navegación | Barra inferior de vidrio: Hoy, Chat, ◆, Agenda, Memoria | Riel de 72 px: insignia con el isotipo, píldora con Hoy, Chat, Agenda y Memoria, avatar al pie |
| Diamante | Al centro de la barra: al tocarlo, la barra se vuelve campo de escritura | En la muesca del panel, a la altura de la sección activa; abre la voz |
| Campo de escritura | Aparece al pedirlo | Flota abajo a la izquierda del panel, con el velo debajo |
| Vos | Avatar en la cabecera | Avatar al pie del riel |
| Buscar | Lupa de la cabecera → paleta | Lupa del riel (900–1319) o búsqueda de la columna derecha (≥ 1320) → paleta ⌘K |
| Modo | Selector dentro del campo | Selector dentro del campo (y del compositor del chat) |
| Hojas | Suben desde abajo, con asa y arrastre | Entran por la derecha |
| Huecos | — | Rincón (abajo a la derecha del panel); desde 1320, pila y abanico |

- Nunca una fila de palabras arriba como navegación: eso es un sitio web.
- El modo se elige donde se escribe (como el selector de modelo de los asistentes actuales), no en la cabecera. «Auto» solo si el backend lo habilita, con el diamante hueco.
- Por debajo de 1320 px la pila y el abanico no existen: nada importante vive solo ahí.
- La única letra por debajo de la chica de la escala (`--fs-small`, 14 px) permitida es la de las pestañas de la barra inferior (11 px).

## 11. Skills de terceros instaladas en el proyecto

Están en `.claude/skills/` y se usan junto con esta (la marca de Ynara gana si hay conflicto):

- **make-interfaces-feel-better** (Jakub Krehel, MIT): micro-pulido con valores exactos. Usarla en cada pasada final;
  su formato de revisión (tabla Antes / Después / Por qué) es el que se le pide al agente `ynara-critico`.
- **impeccable** (Paul Bakaus, Apache 2.0): guías por tarea en `reference/` (`polish`, `audit`, `critique`, `distill`,
  `animate`, `delight`, `adapt`). Leer `reference/craft-floor.md` antes de tocar interfaz. Ynara es modo **Operate**:
  la ambición se nota en la precisión, no en el espectáculo.
  Su lanzador (`scripts/impeccable`) descarga y ejecuta un binario: el agente no lo corre; lo ejecuta la persona si quiere
  el detector automático. Sin lanzador, se lee `DESIGN.md` del monorepo directamente.

Valores que se adoptaron de ellas: presión `scale(.97)`; trazo de ícono 1.5 px junto a texto regular; contorno por
defecto y relleno en la sección activa; ícono que aparece con escala .25 y opacidad; sombra en capas con
desplazamiento; nada de rótulo sobre un título (el dato va debajo); el desplazamiento al entrar se
reserva para los momentos con autoría y el resto entra con un fundido.
