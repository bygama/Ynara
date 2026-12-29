# SCREENS.md: las pantallas del panel

Todas viven en `app/(panel)/`, dentro de `AdminShell`: menú lateral en escritorio y barra
abajo en el celular (menos de 900 px). Cada pantalla abre con `PageHeader`: título, una
bajada y, si hace falta, pestañas y el selector de período (`24h`/`7d`/`30d`/`90d`), que
vale para todo el panel.

> Cada pantalla muestra **agregados** o **metadata exponible**: nunca contenido
> descifrado, `record_hash` ni `target_id`. La única excepción es la lista de Personas,
> que muestra el nombre y el mail **tapado** (enmienda de ADR-017). El contrato de cada
> endpoint está en [`DATA-CONTRACTS.md`](./DATA-CONTRACTS.md).

| Ruta | Qué responde | Datos |
|---|---|---|
| `/` | Si hay algo para mirar y cómo va | `useSystem`, `useUsage(30)`, `useMoat`, `useOverview`, `useUsers` |
| `/personas` | Quiénes la usan y cuánto | `useUsers`, `usePeople` |
| `/personas/modos` | Para qué la usan | `useModes` |
| `/personas/invitaciones` | Códigos de registro | `useInvites` |
| `/gasto` | Cuánto cuesta la IA | `useUsage(days)` |
| `/memoria` | Cuánto recuerda | `useMoat` |
| `/sistema` | Si lo de atrás anda | `useSystem` |
| `/sistema/registro` | Qué se leyó o cambió de la memoria | `useAudit` |
| `/sistema/probar` | Probar un modelo a mano | `useServing` y el stream |

Las rutas de antes (`/usuarios`, `/modos`, `/invitaciones`, `/consumo`, `/moat`, `/audit`,
`/playground`) redirigen (`next.config.ts`).

## Inicio

El título dice cuántas cosas hay para mirar (`features/home/status.ts`). La tarjeta de
marca muestra la más urgente con su salida y el **hilo**: un nodo por pieza, hueco y con
la línea cortada donde algo falla. Al lado, el gasto del mes; abajo, las charlas por día y
los modos.

**No afirma lo que no sabe.** Si el estado no llega, lo dice en el título. Si falta el
gasto, la memoria o una respuesta buena registrada de la IA (`last_call`), el título dice
que falta un dato y la tarjeta, cuál. «Sin saldo» y «clave rechazada» siguen a la vista hasta que haya una
respuesta buena; los errores pasajeros, una hora.

## Personas

- **Charlaron** y **Se sumaron**: personas distintas y cuentas nuevas del período, con la
  cantidad del período anterior y la línea por día.
- **Quiénes son**: nombre, mail tapado, última charla, charlas y gasto del período, plan y
  desde cuándo está. De a 50; primero, quien charló más recién.
- **Cuándo la usan**: un cuadrado por día, desde la primera semana con uso (entre 12 y 26).
  Siempre se ven las últimas semanas: nunca lleva scroll.
- **Dar Premium**: regala el plan hasta una fecha.

## Gasto

El mes contra el presupuesto: el diamante es hoy y el círculo hueco, a dónde llega a este
ritmo (desde el día 5). Después, el período propio de la pantalla (7, 30 o 90 días): gasto
por día, promedio por persona según el plan de **hoy** y modelos usados. Si falta el costo
de alguna llamada se lee «al menos US$X». No incluye la voz, los embeddings, «Probar la
IA» ni las cuentas borradas.

## Memoria

Recuerdos nuevos por día y total por tipo: **Datos** (semántica), **Momentos** (episódica)
y **Costumbres** (procedural); los nombres salen de `features/moat/layers.ts`. Además, las
charlas terminadas que faltan guardar y las costumbres vencidas (`stale`).

## Sistema

- **Estado**: cada pieza con su estado (lleno, anda; hueco rojo, falla; hueco gris, no se
  usa), qué modelo hace cada trabajo y qué versión corre. Si un servidor de prueba apunta
  a la base real, es lo primero que se ve.
- **Registro**: el `audit_log` con filtros, de a 50.
- **Probar la IA**: charla directa con un modelo; gasta saldo, no toca memoria.
