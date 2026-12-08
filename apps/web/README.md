# apps/web — Frontend web de Ynara

Next.js 16 (App Router) + TypeScript strict + Tailwind v4 + shadcn/ui.

## Antes de tocar nada

Leer:
1. [`../../AGENTS.md`](../../AGENTS.md) — reglas no negociables.
2. [`./AGENTS.md`](./AGENTS.md) — reglas específicas de este app.
3. [`../../DESIGN.md`](../../DESIGN.md) — sistema visual (vacío
   hasta aprobación: usar tokens genéricos de Tailwind).

## Estructura

```
src/
├── app/         # App Router (rutas, layouts, páginas)
├── components/  # Componentes reutilizables (UI + presentational)
├── features/    # Features por dominio (chat, memoria, settings...)
├── lib/         # Utilidades, clients HTTP, helpers
├── config/      # Configuración estática del site
├── styles/      # CSS extras si no entran en globals.css
└── types/       # Types compartidos del frontend
```

## Stack

- Next.js 16 (App Router)
- TypeScript strict
- Tailwind CSS v4 (CSS-first config)
- shadcn/ui (componentes base, copy-paste)
- GSAP + Lenis (animación + smooth scroll)
- TanStack Query v5 (data del cliente)
- Zustand v5 (estado global mínimo)
- React Hook Form + Zod (formularios + validación)
- Sesión JWT contra FastAPI (Zustand en `sessionStorage`)

## Scripts

```sh
pnpm dev            # dev server :3000
pnpm build          # build de producción
pnpm start          # serve del build
pnpm test           # tests
pnpm typecheck      # tsc --noEmit
```

## Variables de entorno

Copiar `.env.example` a `.env.local` y completar.

### Mocks (MSW) y dev contra el backend real

`NEXT_PUBLIC_ENABLE_MOCKS` es **flag-driven con default OFF**. Sin `.env.local`,
`pnpm dev` pega al **backend real** (`NEXT_PUBLIC_API_URL`) — una cuenta nueva ve
SU data, no fixtures. Para desarrollar **offline-first** sobre MSW (sin levantar
el backend) se opta-IN:

```sh
# apps/web/.env.local
NEXT_PUBLIC_ENABLE_MOCKS=true
```

Con mocks off (default), `pnpm dev` necesita el backend corriendo en
`NEXT_PUBLIC_API_URL` (default `http://localhost:8080`). En `production` los mocks
están **siempre off** sin importar el flag (hard-gate por `NODE_ENV`).

Para entrar directo al app shell sin login ni onboarding, junto con los mocks:

```sh
# apps/web/.env.local
NEXT_PUBLIC_DEV_SKIP_AUTH=true
```

Arma una sesión de mentira al cargar (`src/stores/user.ts`). Para volver a ver el
login hay que sacar el flag y reiniciar `pnpm dev`. En `production` no corre.

Contra el backend real (mocks apagados), la sesión de mentira no sirve: el backend
la rechaza. Para entrar solo con una cuenta de desarrollo de verdad:

```sh
# apps/web/.env.local
NEXT_PUBLIC_DEV_LOGIN_EMAIL=vos@example.com
NEXT_PUBLIC_DEV_LOGIN_PASSWORD=la-contraseña-de-esa-cuenta-local
```

El paso de login la usa al cargar y sigue a la app (o al onboarding, si la cuenta no
lo terminó); si falla, muestra el login de siempre. Va al bundle de desarrollo: usar
solo una cuenta de prueba local. En `production` no corre.

### Ingreso con Google

`NEXT_PUBLIC_GOOGLE_CLIENT_ID` es el Client ID web de Google (público: no hay client
secret, ADR-032). Sin la variable la web no muestra el botón «Continuar con Google» ni
suma los orígenes de Google a la CSP. Se lee **en el build**: el botón la inlinea en el
bundle y la CSP sale de `headers()` en `next.config.ts`, así que tiene que estar cargada
donde se corre `next build`, no solo en el runtime. En el cliente OAuth de Google, los
orígenes autorizados son `http://localhost`, `http://localhost:3000` y el dominio de prod.

En desarrollo, con la variable, `Referrer-Policy` pasa a `no-referrer-when-downgrade`:
Google lo pide para probar su botón en `http://localhost`. En producción sigue
`strict-origin-when-cross-origin`.

## Web instalable

La web se puede instalar como una app: en la compu y en Android desde Chrome o Edge, y
en iPhone y iPad desde Safari («Compartir» → «Agregar a Inicio»). Una vez instalada se
abre en su propia ventana, sin la barra del navegador.

- `src/app/manifest.ts`: el nombre, los colores y los íconos que lee el navegador.
- `public/icons/`: los íconos. Salen del ícono oficial de la app
  (`apps/mobile/assets/app-icon.png`); si cambia ese, se regeneran estos.
- `src/features/install/`: la opción «Instalar». Aparece en el primer paso de la
  bienvenida y en Tú, solo cuando hay algo para ofrecer: si ya está instalada, o el
  navegador no deja instalarla, no se dibuja.

No hay service worker: para instalarla no hace falta, y sin conexión Ynara no tiene qué
mostrar. Para probar la instalación hace falta HTTPS o `localhost`, y una ventana común
(en incógnito el navegador no la ofrece). Chrome la ofrece recién cuando la persona tocó
la página al menos una vez y pasó unos 30 segundos en ella: hasta entonces «Instalar» no
aparece.

Dos límites que conviene saber:

- La sesión vive en `sessionStorage`, así que la web instalada pide entrar de nuevo
  cada vez que se cierra del todo.
- La web no manda avisos de recordatorios.

> **Regla #5**: prohibido usar `@supabase/supabase-js` desde acá.
> Todo dato pasa por la API de FastAPI.
