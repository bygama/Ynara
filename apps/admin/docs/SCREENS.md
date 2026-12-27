# SCREENS.md — Las pantallas del panel

Catálogo de las pantallas de `apps/admin` y de los datos que muestra cada una.
Todas viven bajo `app/(panel)/` y comparten el shell (sidebar + topbar con el
rango temporal global). El rango (`24h`/`7d`/`30d`/`90d`) vive en el topbar y se
inyecta como query param `range=` en todas las pantallas salvo System Health y
Consumo (que tiene su propio selector de días).

> Invariante: cada pantalla muestra **agregados** o **metadata exponible**.
> Nunca contenido descifrado, `record_hash`, `target_id` ni PII (reglas #2/#4).
> El contrato de cada endpoint está en [`DATA-CONTRACTS.md`](./DATA-CONTRACTS.md).

---

## F1.1 — Overview · `/` (`(panel)/page.tsx`)

Vista de un vistazo del estado del sistema.

- **KpiStrip** (4 KPIs): usuarios totales (+delta), sesiones en rango
  (+sparkline), memorias consolidadas (suma de las 3 capas), eventos de audit en
  rango.
- **AreaTimeSeries**: sesiones/día en el rango.
- **ModeBarChart** compacto: mix de modos + link a `/modos`.
- **AuditPreview**: 6 filas recientes de audit + link a `/audit`.
- **Datos**: `useOverview(range)` → `GET /v1/admin/overview?range=`.

## F1.2 — Usuarios & Actividad · `/usuarios`

Actividad y crecimiento de la base de usuarios.

- **ActivityKpis**: DAU/WAU/MAU, cada uno con sparkline + delta. Rotulado
  **"aprox. por sesiones"** (no hay `last_active_at`; es un proxy honesto).
- **UsageHeatmap**: grid 53×7 estilo GitHub, escala de opacidad de azul
  (`--heat-*`). `note` aclara que es actividad estimada por sesiones.
- **ConversionFunnel**: efímeros vs registrados + % conversión. Rotulado
  **"estimado"** (sin timestamp de conversión).
- **SignupsTable**: signups/día (de `users.created_at`).
- **Datos**: `useUsers(range)` → `GET /v1/admin/users?range=`.

## F1.3 — Modos · `/modos`

Cómo se reparte el uso entre los 5 modos.

- **ModeMix** (`ModeDonut`): mix de sesiones por modo, slices con los fills
  oficiales de modo, centro con el total, leyenda con count/%.
- **ModeDuration** (`ModeBarChart valueFormat="min"`): duración media por modo
  (`ended_at - started_at`), **solo sesiones cerradas**; rotula n cerradas / n
  abiertas.
- **ModeCardStrip**: 5 cards, barra de acento superior con el tint del modo,
  nombre + blurb (de `MODES`) + 2 métricas. Acá cantan los 5 tints oficiales.
- **Datos**: `useModes(range)` → `GET /v1/admin/modes?range=`.

## F1.4 — Salud del Moat · `/moat` (pantalla insignia)

El "moat": lo que Ynara recuerda, en tres capas.

- **MoatHealthHero** ("latido de la memoria"): `LivingField variant="network"`
  como anillos de nodos (externo=semántica, medio=episódica, interno=procedural;
  densidad ∝ count). Centro: total consolidado. Backlog = nodos pulsantes.
- **MoatTower** ×3: skyline de las 3 capas (count + delta + barra proporcional,
  color de capa `--layer-*`).
- **LayerGrowth** (`LineMultiSeries`): crecimiento de las 3 capas en el tiempo.
- **ProceduralHealth** (`ConfidenceHistogram`): distribución de `confidence` +
  % stale (sano=azul, stale=error).
- **ConsolidationHeartbeat**: orbe con `--orb-beat` mapeado al backlog +
  episodics recientes (solo `occurred_at` + flag sensitive, **sin** summary).
- **Datos**: `useMoat(range)` → `GET /v1/admin/moat?range=`. **Nunca descifra
  `content`/`summary` ni expone hash.**

## F1.5 — Audit Log · `/audit` (vista soberana)

El `audit_log` filtrable, respetando el perímetro.

- **AuditFilters** (sticky bajo topbar): `operation`, `target_layer`,
  `origin_mode`, `origin_model_id` (campo de texto con el id exacto del modelo;
  se aplica con Enter o al salir del campo), toggle `sensitive`. El rango hereda
  del topbar.
- **AuditTable** + **AuditRow**: tabla editorial (hairlines, header sticky,
  orden `created_at` desc, `tabular-nums` en tiempos). Chips por `operation`,
  badge por `target_layer`, `ModeChip` por `origin_mode`, el modelo de origen
  (`origin_model_id` tal cual, o el enum de antes en las filas viejas) + tool,
  `Diamond` si `sensitive`. **La fila NO incluye `record_hash` ni `target_id`** (omitidos en
  el Zod, no solo en render). Paginación `limit/offset`.
- Banner soberano: *"Vista soberana — sin hash de integridad ni contenido
  descifrado."*
- **Datos**: `useAudit(filters, page, range)` → `GET /v1/admin/audit?...`.

## F1.6 — System Health · `/sistema`

Estado de runtime e infra (sin métricas de negocio, sin `range`).

- **ProdGuardBanner**: lo primero que ve el operador. Guard activo → franja
  calma; DB de prod en dev → franja roja (incidente 2026-05-31).
- **StatusCard** ×2: Postgres (`SELECT 1`) + Redis (PING). Dot de estado
  (**azul plano = OK**, error = down), latencia `tabular-nums`, último check.
- **AiProviders** ("Proveedores de IA"): una tarjeta con dos grupos. LLM: un
  bloque por proveedor de `LLM_PROVIDERS`, en su orden (principal y respaldo),
  con host, modo (`fake`/`api`), alias → id de modelo y estado. Embeddings:
  modelo, host, modo, dimensión y estado. Estados: OK (azul plano), caído
  (error) y sin configurar (`ink-soft`, backend `fake`). Nunca muestra una URL
  entera ni una credencial.
- **RuntimeInventory**: config no sensible — los alias de modelo
  (agente/conversacional), los 5 modos, head de Alembic y build version.
- **Datos**: `useSystem()` → `GET /v1/admin/system` (sin `range`).

## Consumo · `/consumo`

Cuánta plata gasta Ynara en IA, en dólares estimados.

- **MonthBudget**: gasto del mes calendario contra el presupuesto, con barra y
  porcentaje. Avisa en texto desde 80% y al llegar a 100%. No depende del
  selector de días.
- Selector propio de 7 / 30 / 90 días (default 30).
- **DailySpend**: gasto por día, con los días en cero.
- **PlanAverages**: promedio por persona activa (con uso en el período), gratuito
  y Premium por separado, con cuántas personas son. El plan es el de **hoy**.
- **PeopleTable**: por persona, id corto, plan, gasto, llamadas y último día.
- **ModelBreakdown**: por modelo; marca los que no tienen precio cargado.
- Un gasto al que le falta una parte se lee «al menos US$X» (o «sin dato»), con el
  motivo en texto: llamadas que no informaron su uso o sin costo guardado.
- **No incluye** la voz (ElevenLabs), los embeddings, el Playground ni las cuentas
  borradas.
- **Datos**: `useUsage(days)` → `GET /v1/admin/usage?days=`.
