# Ynara · sitio

La web de presentación de **Ynara**, el asistente personal con memoria (tesis Da Vinci 2026).
Son dos cosas: el inicio, que cuenta qué es la app, y el deck de la tesis en `/presentacion`.

## La idea

**Un hilo recorre todo el inicio.** El lío entra por la izquierda y sale ordenado en el
celular; de ahí nace el hilo, que junta las pantallas de la app, se enreda, se tensa, se hunde
en el agua, pasa por lo que Ynara recuerda, cruza lo que le contás y lo deja cifrado, sostiene
los precios y, al final, dibuja el logo: el rombo que lo llevaba era la cabeza.

Los papeles y la letra a mano son de la portada; del hilo, más abajo, cuelgan etiquetas de
cartón. Del agua para abajo está la noche de la marca,
con las ondas de la guía, y mandan el hilo, los rombos y la tipografía. El rombo sale azul, como
en la app, y se va poniendo violeta, como en el logo, mientras el hilo se enreda.

## Stack

Next.js 16 (App Router) · React 19 · TypeScript · Tailwind v4 · three.js 0.164 ·
GSAP 3.12 (ScrollTrigger + SplitText) · Lenis · Biome.

## Arquitectura

```
src/
  app/                  layout · page (el inicio) · 404 · SEO (robots, sitemap)
                        · /presentacion (deck, layout propio) · /lab (sandbox de dev)
  components/
    journey/            las partes del inicio, en el orden en que las pone `page.tsx`
      Thread.tsx        el hilo en compu: lo mueve el scroll, y dice cuándo corre el final
      Strand.tsx        un tramo suelto del hilo (Precio, Preguntas y los de celular)
      AskChat.tsx       las preguntas, hechas en una charla
      Depths.tsx        las ondas que están atrás de todo, del agua para abajo
      papers/           los papeles de la portada
      stage.css         las medidas: `--u` es un píxel del dibujo de 2034 × 1013
    deck/               motor del deck de tesis + living-field/ (su fondo propio)
    field/              CascadeField: el terreno de luz WebGL del deck y de /lab
    ui/ site/ motion/   primitivos (YnaraMark, YnaraLockup, Phone, SiteNav, Button…)
  content/              todos los textos: ynara.ts (inicio) y deck.ts (deck)
  lib/                  motion.ts (GSAP y cortes de pantalla), strand.ts, tangle.ts, water.ts,
                        ending.ts (cómo el hilo arma el logo),
                        cord.ts (un cabo suelto, para la página de error), ties.ts (del texto a la pantalla)…
public/
  brand/                las ondas, sacadas de docs/brand/Ynara-Universo-de-Marca.html. Las de
                        celular son las mismas, paradas y en imagen: ahí un dibujo cuesta más
  app/                  capturas de la app y el código QR con su dirección
```

En **compu** el hilo va con el scroll. En **celular** nada va atado al dedo: cada tramo se mueve
solo cuando aparece, una vez. Con menos movimiento, o sin JavaScript, está todo a la vista desde
el principio.

Los textos que hablan de datos salen de la política de privacidad de la app, y los de precio, de
ADR-043: si alguna cambia, se revisan en `content/ynara.ts`. Reglas y mapa completo en
[`AGENTS.md`](./AGENTS.md).

## Desarrollo

```bash
pnpm dev        # http://localhost:3000
pnpm build      # build de producción
pnpm typecheck  # tsc --noEmit
pnpm lint       # biome
```

## Calidad

a11y AA (reduced-motion = frame estático + contenido completo, scrims de legibilidad,
foco visible, semántica), perf (DPR cap, pausa fuera de viewport, dispose, malla
liviana en mobile), SEO (metadata + JSON-LD + OG + sitemap/robots), responsive real.
