# AGENTS.md — Ynara

Asistente personal adaptativo con memoria propia. Monorepo pnpm + turbo: Next.js 16 (`apps/web`, `apps/admin`, `apps/landing`), Expo (`apps/mobile`) y FastAPI + SQLAlchemy 2 async + Postgres 16 con pgvector (`apps/backend`). La inferencia va por API con dos alias de modelo, `conversacional` y `agente` (ADR-028, ADR-031); la memoria es propia, en 3 capas cifradas por usuario (ADR-010).

Cada app tiene su `AGENTS.md` con sus comandos y trampas.

## Validation expectations

Antes de abrir o actualizar un PR, `bash scripts/ynara-doctor.sh` sale con exit 0. Además, según lo que tocaste:

- Backend: `cd apps/backend && uv run ruff check . && uv run ruff format --check . && uv run pytest`
- Frontend: `pnpm biome check . && pnpm turbo run typecheck && pnpm turbo run test`
- Migración Alembic: `cd apps/backend && uv run alembic check && uv run alembic upgrade head && uv run alembic downgrade -1 && uv run alembic upgrade head`
- Solo docs: que los links internos no estén rotos.

## Reglas no negociables

Todas bloquean el merge: un PR que no las cumple se rechaza.

1. **Confirmación humana** antes de `git commit`, `git push`, `git rebase`, `git tag`, instalar dependencias (`pnpm add`, `pnpm install`, `uv add`, `uv sync`) y cambiar `.md` raíz, `ynara.config.json` o migraciones Alembic. `main` se actualiza solo con un PR mergeado en GitHub por rebase merge (`gh pr merge <N> --rebase --delete-branch`): nunca push directo, merge local, force-push ni borrar `main`, aunque haya OK para el comando. Sincronizar siempre con `git pull --rebase` (`git config --global pull.rebase true`) y `git rebase origin/main`, nunca con merge ni con un `git pull` plano. La review de un cambio la hace un agente o una persona distinta de quien lo escribió. Flujo completo en [`CONTRIBUTING.md`](./CONTRIBUTING.md#flujo-de-trabajo).

2. **Nunca tocar secrets.** Prohibido leer, copiar, mover o commitear `.env`, claves API, tokens, certificados. Si detectás un secret expuesto, alertá y no toques nada.

3. **Tablas sagradas.** Las tablas de memoria (`semantic_memory`, `episodic_memory`, `procedural_memory`) y `audit_log` (sus modelos, schemas, los wrappers de `app/memory/` y las migraciones que las afecten) no cambian sin tests pasando y **1 aprobación humana formal en el PR** (no alcanza el OK de quien lo abrió), en un commit propio. `conversation_turns` vive en `app/memory/` pero es operativa, no sagrada.

4. **Privacidad de datos y proveedores de IA.**
   - **4a. Datos de usuario.** Nunca contenido del usuario (mensajes, memoria, agenda, audio y transcripciones) ni PII en logs, mensajes de error, métricas ni Sentry: se loguean ids opacos, enums y `type(exc).__name__`. Los datos de usuario no van a terceros (APIs externas, analytics, servicios de IA), salvo a los proveedores de IA aprobados en 4b y solo para la inferencia, y al proveedor de mail de [ADR-034](./docs/architecture/adrs/ADR-034-recuperar-la-contrasena-por-mail.md) solo la dirección y el código del mail de recuperación de la contraseña. Los avisos por Web Push ([ADR-042](./docs/architecture/adrs/ADR-042-avisos-por-web-push.md)) llevan contenido del usuario solo cifrado de punta a punta (RFC 8291) hasta el navegador suscripto: el servicio de push del navegador ve el endpoint, la hora, el tamaño y un `Topic` hasheado, nunca el texto. Los planes pagos ([ADR-043](./docs/architecture/adrs/ADR-043-planes-y-cobro-con-mercado-pago.md)) le mandan a Mercado Pago solo el mail del que paga, el monto y un id opaco de la suscripción: el pago lo hace la persona en Mercado Pago y el backend nunca ve datos de la tarjeta. Minimización: a cada llamada va solo lo que esa llamada necesita.
   - **4b. Proveedores de IA.** La inferencia (chat, agente, consolidación de memoria, embeddings y voz: audio a texto y texto a audio, [ADR-029](./docs/architecture/adrs/ADR-029-voz-por-api.md)) se consume por API, con HTTP compatible con OpenAI, con la Messages API de Anthropic ([ADR-031](./docs/architecture/adrs/ADR-031-cliente-nativo-messages-api.md)) o, para la voz, con la API de ElevenLabs, y el único lugar del backend que habla con los proveedores es `apps/backend/app/llm/clients/providers/`. Las credenciales son secretos en variables de entorno (regla #2): nunca en el código, en `ynara.config.json` ni en logs. Para datos reales de usuarios solo se usan proveedores con DPA y cláusulas modelo de la AAIP firmadas (Ley 25.326) y que no entrenen con los datos; hasta cerrar las compuertas de [ADR-028](./docs/architecture/adrs/ADR-028-inferencia-por-api.md), se pueden usar proveedores que no entrenen con los datos exclusivamente para pruebas y evaluación con datos sintéticos. Prohibido llamar APIs de IA desde cualquier otro lugar del backend y desde `apps/web`, `apps/mobile`, `apps/admin` o `apps/landing`.

5. **Cliente Supabase prohibido en el frontend.** Supabase es solo Postgres gestionado: nada de `@supabase/supabase-js` en `apps/web/` o `apps/mobile/`, ni Supabase Auth, Storage, Realtime, Edge Functions o RLS como autorización primaria. Todo dato pasa por FastAPI ([ADR-005](./docs/architecture/adrs/ADR-005-supabase-mvp-postgres-selfhosted-v2.md)).

6. **Conventional Commits en español.** `tipo(scope): descripción`, con la descripción en imperativo (`agregar`) o noun-phrase del artefacto (`modelo SQLAlchemy User`), nunca gerundio ni pasado. Co-autor humano o IA: trailer `Co-Authored-By:`. Detalle en [`docs/conventions/COMMITS.md`](./docs/conventions/COMMITS.md).

7. **Commits atómicos.** Un commit = un cambio lógico: no mezclar refactor con feature ni feature con docs. Un PR de más de ~200 líneas o que toca más de 3 archivos de áreas distintas se splitea antes de pushear.

8. **Scope obligatorio** para cambios en apps o packages (`feat(web):`, `fix(backend):`); sin scope solo en cambios cross-cutting reales.

9. **Rioplatense** en docs, contenido de usuario y chat: voseo, sin peninsular. Identificadores en inglés; comentarios y docs en español.

## Gotchas

- **Modos.** Cada modo usa un alias, capas de memoria y tools definidos en [`ynara.config.json`](./ynara.config.json). `conversacional` solo lee memoria y no llama tools; `agente` lee, escribe y llama tools. El código conoce el alias, no el modelo, y el único punto de entrada al LLM es `apps/backend/app/llm/router.py`.
- **Escritura de memoria** siempre asíncrona vía Celery, fuera del path de respuesta. Si hace falta sincrónica, parar y discutir.
- **`app/services/`** recibe sus deps por argumento: no importa de FastAPI ni de SQLAlchemy.
- **Zod** (`packages/shared-schemas/`) es mirror manual de Pydantic, que es la fuente de verdad: si divergen, corregir Zod en el mismo PR.
- **Catálogos del backend** (`apps/backend/docs/`: ENDPOINTS, MODELS, TOOLS, MIGRATIONS) se actualizan en el mismo PR que el código; CI chequea ENDPOINTS y MIGRATIONS.
- **`apps/admin`** es read-only sobre agregados, nunca sobre contenido de usuario (ADR-017). **`apps/landing`** no consume el backend.
- **Tailwind:** v4 CSS-first en web (sin `tailwind.config.ts`; tokens en `globals.css`); mobile sigue en Tailwind 3 por NativeWind.
- **`.gitignore`** ancla `/models/` y `/checkpoints/` a la raíz: sin la barra oculta `apps/backend/app/models/`.
- **Rama nueva:** `git checkout -b` ramifica desde HEAD, no desde `main`. Después de revisar un PR ajeno, volver a `main` actualizado antes de crear la rama, o la rama arrastra esos commits (pasó en el PR #13). El doctor lo chequea.
- **App nuevo:** el doctor y los workflows de CI listan los apps a mano; si llega copiado de otro repo, sacarle el `.git` anidado, su lockfile y su workspace.

## Map

- `docs/architecture/adrs/` — por qué se decidió algo. Un cambio de stack, modelos, memoria o infra lleva ADR antes del PR (skill `adr-create`).
- `.claude/skills/` — procedimientos: agregar un modo, una tool, una capa de memoria, crear un ADR, diseñar interfaz.
- `docs/operations/` — deploy y runbook. `IDENTITY.md` y `docs/product/` — voz y modos.
- `docs/conventions/AI-GUIDELINES.md` — trampas con ejemplos de código.
