# COMPONENTS.md: inventario de componentes

Color **plano** por token (`var(--...)`), `tabular-nums` en todo número y movimiento con las
clases `.anim-*` de `styles/motion.css`. El degradé de marca vive solo en `LivingField`,
`YnaraMark` e `YnaraOrb`, y en las superficies `surface-brand` / `surface-isotipo`, que
usan `Rail` y `HomeStatus`: un momento de marca por pantalla.

> Si agregás un componente, sumalo acá en el mismo PR.

## `components/shell/`

| Componente | Qué hace |
|---|---|
| `AdminShell` | El marco: menú, contenido y barra del celular. |
| `Rail` / `BottomBar` / `MobileTopbar` | Menú lateral (900 px o más), barra de abajo y encabezado del celular. |
| `nav-items.ts` | Las cinco secciones y las pestañas de Personas y Sistema. |
| `PageHeader` | Título, bajada, pestañas y período de cada pantalla. |
| `SectionTabs` | Las pestañas de una sección. |
| `RangeSelector` | El período, guardado en `useRangeStore`. |
| `AccountMenu` | Cambiar entre Marfil y Noche, y cerrar sesión. |
| `AuthGuard` | Manda a `/login` sin sesión y recuerda a dónde volver. Ver [`AUTH.md`](./AUTH.md). |

## `components/ui/`

`Block` (título, nota y contenido, sin tarjeta) y `Figure` (la cifra con su contexto) arman
casi todas las pantallas. `Skeleton` y `LoadError` son la carga y el error de cada bloque;
`EmptyStateCard`, el vacío.

El resto se porta de `apps/web/src/components/ui/`: `Button`, `Card`, `OptionCard`,
`ChipGroup`, `ModeChip`, `Diamond`, `ProgressDots`, `Toast`, `Sheet`, `SuggestionCard`,
`Switch`, `YnaraMark`, `YnaraWordmark`, `YnaraOrb`, `LivingField`, `modes.ts`.

## `components/charts/`

| Gráfico | Qué dibuja |
|---|---|
| `DayLine` | Una línea con un nodo por día y un diamante en hoy. Hasta 10 días escribe cada valor; con más, el pico, hoy y el que se señala. |
| `ModeDots` | Un modo por fila, de mayor a menor. |
| `WeekMap` | Un cuadrado por día y una columna por semana, siempre dentro de su ancho. |

## `features/<feature>/components/`

| Feature | Componentes |
|---|---|
| `home/` | `HomeView`, `HomeStatus`. Qué está mal y cómo se dice, en `status.ts`. |
| `users/` | `UsersView`, `PeopleList` |
| `modes/` | `ModesView` |
| `usage/` | `UsageView`, `MonthSpend`, `SpendFigure`. Cálculos y formato de dólares, en `summary.ts`. |
| `moat/` | `MoatScreen` |
| `system/` | `SystemView` |
| `audit/` | `AuditScreen`, `AuditFilters`, `AuditTable`, `AuditRow` |
| `invites/`, `plans/`, `playground/` | Códigos, «Dar Premium» y «Probar la IA» |

`overview/` y `auth/` tienen solo hooks y schemas.
