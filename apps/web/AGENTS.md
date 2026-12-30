# apps/web/AGENTS.md — Reglas del frontend web

> Fuente canónica del repo: [`../../AGENTS.md`](../../AGENTS.md).
> Acá solo reglas específicas del frontend web.

## Reglas duras

1. **Sin cliente Supabase** (regla #5 del contrato global).
   Prohibido `import "@supabase/supabase-js"` en cualquier archivo
   de este app. Todo va por la API de FastAPI.
2. **Sin llamadas directas a APIs de IA externa** (regla #4).
   Prohibido `openai`, `anthropic`, `@google/generative-ai` desde
   este app. La inferencia está en el backend.
3. **TypeScript strict.** Sin `any`. Sin `// @ts-ignore` salvo
   justificación.
4. **No hardcodear colores ni tipografías.** Tokens vía CSS variables
   en `globals.css`, consumidos por Tailwind v4 `@theme`. Sistema visual
   completo documentado en [`../../DESIGN.md`](../../DESIGN.md).

## Patrones recomendados

- **Server components por defecto.** Marcar `"use client"` solo
  cuando hace falta (eventos, hooks de cliente).
- **TanStack Query v5** para data de cliente. Nada de `useEffect +
  fetch` para fetching.
- **Zustand** solo para estado verdaderamente global (no por feature).
  Cada feature tiene su propio store si lo necesita; sin singleton
  monstruo.
- **React Hook Form + Zod** para formularios. Schemas Zod
  compartidos vienen de `@ynara/shared-schemas`.
- **GSAP + Lenis** para animaciones; respetar
  `prefers-reduced-motion`.

## Cliente HTTP

`src/lib/api.ts` (TODO crear) tiene un fetcher tipado que apunta al
backend. Usar **ese** cliente, no `fetch` crudo regado por la app.

## Naming

- Rutas Next.js: `kebab-case` (`/modo-bienestar`, no `/modoBienestar`).
- Componentes: `PascalCase.tsx` si son principales (`ChatPanel.tsx`),
  `kebab-case.tsx` para utilidades.
- Hooks: `useNombre.ts`.

## Dónde viven las primitives

- **`apps/web/src/components/ui/`** → primitives web-only (Button, Card,
  TextField, OptionCard, YnaraMark, etc.). Pueden usar APIs DOM y
  Tailwind sin restricciones.
- **`apps/web/src/components/`** (raíz) → composiciones no-feature
  (header global, footer, etc.).
- **`apps/web/src/features/<feature>/`** → todo lo de un feature
  (steps, hooks, store, schemas, tests, componentes propios).
- **`packages/ui/`** → reservado para cosas **realmente** web/mobile
  compartibles y RN-compatibles. Por ahora vacío. No mover primitives
  acá hasta que haya consumidor mobile.

## Diseño nuevo (`FEATURES.newDesign`)

El marco y los componentes del diseño nuevo viven detrás del interruptor
`FEATURES.newDesign` (`NEXT_PUBLIC_NEW_DESIGN`, apagado por defecto). Apagado,
la app es la de siempre. Es una variable de build (se inlinea al compilar, y el
`Dockerfile.web` la recibe como `ARG`): `true` prende el diseño nuevo; `false` o vacía y
redeployar es el rollback. Cualquier otro valor rompe el build.

- **Tokens:** `src/app/globals.css`, bajo `html[data-ui="v2"]`, con los nombres
  de la demo (`--bg`, `--surface`, `--ink*`, `--s1…--s6`, `--d-*`,
  `--spring-*`, `--tint`, `--grad-*`, `--noche-profunda*`, `--corner-tint`).
- **Componentes compartidos:** `src/components/kit/` (superficie de marca,
  diamante, hoja, avisos, pila, abanico, rincón, segmentado, íconos) y
  `src/components/frame/` (el marco, `FrameSlot`, `useFrameActions`,
  `ModePicker`, `KitRoot`, los enlaces a un ítem de `links.ts`). Estilos en
  `src/styles/kit.css`, clases `y-*`.
- **CSS de cada pantalla:** una hoja por feature,
  `src/features/<feature>/<feature>.css`, importada desde el componente raíz
  de la pantalla (nunca desde `app/` ni desde `globals.css`), todo adentro de
  `@layer components { … }`. Prefijos: `y-hoy-`, `y-agenda-`, `y-chat-`,
  `y-voz-`, `y-mem-`, `y-vos-`, `y-onb-`. Nadie redefine una clase `y-*` del
  kit ni un token: si falta algo compartido, se suma en `components/` o en
  `kit.css`. Sin gradientes propios (el guard de
  `src/__tests__/gradient-guard.test.ts` lo revisa); media queries con los
  cortes de `BREAKPOINTS` (`56.25rem`, `62.875rem`, `82.5rem`).

### Cuándo una pieza del kit está terminada

Una pieza de `components/kit/` se usa en una pantalla recién cuando:

- resuelve sus estados: normal, foco, apretada, apagada, cargando y error, los que le toquen;
- se ve bien en Marfil y Noche, a 375 y 1440 px, y con el texto grande;
- respeta «menos movimiento»;
- se maneja con teclado y lector de pantalla, y en el celular mide al menos 44 px;
- tiene test de teclado y de nombre accesible;
- está en `/test-ds`.

## Sandbox del design system

`/test-ds` ([`src/app/test-ds/page.tsx`](src/app/test-ds/page.tsx))
renderiza el sistema visual entero (paleta, tipografía, gradientes,
modos, botones, cards). Después de cada cambio a `globals.css` o
primitives, abrir `/test-ds` y verificar a ojo antes del PR.

## Tests

- Vitest o Jest (TODO decidir y reflejar en `package.json`).
- E2E con Playwright (vive en `tests/e2e/` en el root del monorepo).
