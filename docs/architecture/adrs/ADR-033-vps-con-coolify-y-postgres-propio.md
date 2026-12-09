# ADR-033: Backend y web en el VPS con Coolify, y Postgres propio en vez de Supabase

## Estado

Propuesto

Enmienda [ADR-005](./ADR-005-supabase-mvp-postgres-selfhosted-v2.md): Postgres self-hosted se
adelanta al primer deploy, y Supabase no llega a usarse.

## Fecha

2026-12-02

## Contexto

`DEPLOY.md` describía la web en Vercel y el backend en un VPS detrás de Cloudflare Tunnel, con
la base en Supabase durante el MVP (ADR-005). Nada de eso llegó a producción.

El VPS que hay es el de Mateo en Hostinger. Corre con Coolify y lo comparte con otros
proyectos suyos (el portfolio con su API y su Postgres, y tres sitios más). Coolify trae
Traefik, que termina el TLS con Let's Encrypt y enruta por la red interna de Docker. El VPS
tiene 7.8 GiB de RAM, sin swap, y unos 80 GB de disco libres.

Mateo pidió que la base viva en el VPS y no usar Supabase. La base de producción no existía
todavía, así que no hay datos que migrar.

## Decisión

### D1. Backend y web en el VPS, detrás del Traefik de Coolify

- **Backend:** api, worker, beat, Redis y Postgres van en un solo recurso de Coolify, de tipo
  Docker Compose, desde `infra/coolify/docker-compose.yml`. El dominio es
  `ynara-api.mateogs.tech`, en el servicio `api` y el puerto 8080.
- **Web:** `apps/web` es otro recurso, de tipo Dockerfile, desde `infra/docker/Dockerfile.web`.
  El dominio es `yanarapp.mateogs.tech`, en el puerto 3000.

Esto reemplaza a Cloudflare Tunnel y a Vercel.

Ningún servicio publica puertos en el host: solo `expose`, porque el VPS es compartido.

### D2. Postgres 16 con pgvector dentro del compose del backend

La base es la imagen `pgvector/pgvector:0.8.7-pg16-bookworm`, en la red interna del recurso. Es la del CI con la versión fija: la etiqueta `pg16` se mueve con cada versión de pgvector y de Debian, y un cambio de glibc desfasa los índices de texto de una base que ya existe.
Tiene su volumen y no publica puertos. El usuario `ynara` es superusuario de su instancia, así
la migración inicial crea las extensiones.

Las reglas de ADR-005 siguen valiendo: todo acceso a datos pasa por FastAPI y la base es
Postgres liso.

### D3. Las claves internas las genera Coolify

- **Claves internas:** la pass de Postgres y la de Redis, el `JWT_SECRET` y la master key de
  la memoria salen de las variables mágicas de Coolify (`SERVICE_HEX_64_*` y
  `SERVICE_REALBASE64_MEMORYKEY`). Nadie las escribe a mano, y ninguna va en el repo.
- **Credenciales de los proveedores:** IA, embeddings y voz se cargan en el panel.

La master key se copia al gestor de secretos del equipo: si se pierde, la memoria cifrada no
se lee más.

### D4. Las migraciones van a mano

Las migraciones se aplican desde la terminal del contenedor `api` en Coolify, con confirmación
humana antes del `upgrade`, como pide el RUNBOOK. El deploy no migra solo.

### D5. La URL de la API se hornea en la imagen de la web

`NEXT_PUBLIC_API_URL` se pasa como build arg: Next la inlinea al compilar, así que cambiarla
obliga a recompilar.

## Consecuencias

### Positivas

- Todo corre en un VPS que ya se paga, sin cuentas nuevas.
- La base queda aislada de las otras bases del VPS: está en otra red y no tiene puerto
  publicado.
- Coolify renueva los certificados y redeploya desde el panel.

### Negativas

- No hay backups de la base. Coolify los da para sus bases gestionadas, no para un Postgres
  dentro de un compose. Hace falta un `pg_dump` programado antes de cargar datos reales.
- Ynara comparte la RAM y el disco con los otros proyectos, sin swap. Un pico de Ynara puede
  afectar a los demás, y al revés.
- Coolify pasa las variables del panel como build args si no se le dice otra cosa. El backend
  va con *Build secrets* en Docker BuildKit secrets, para que los secretos no queden en la
  metadata de la imagen.
- Cambiar la pass de Postgres en el panel no cambia la de la base: initdb corre solo con el
  volumen vacío.
- La web pierde los previews por PR que daba Vercel.

## Alternativas descartadas

- **Un proyecto nuevo de Supabase.** Mateo no quiere depender de Supabase, y ADR-005 ya
  apuntaba a self-hosted.
- **La base como recurso gestionado de Coolify.** Trae backups desde el panel, pero queda en
  otra red y suma otro recurso que conectar a mano. Queda como opción si los backups por
  `pg_dump` no alcanzan.
- **Seguir con Vercel para la web.** Funciona, pero es otra cuenta, y la CSP y la URL de la
  API quedarían en dos lugares distintos.
- **Cloudflare Tunnel.** Traefik ya termina el TLS en el VPS, así que el túnel no suma nada.

## Implementación

- `infra/coolify/docker-compose.yml` y `infra/docker/Dockerfile.web`, en la rama
  `feat/infra-coolify`.
- El procedimiento está en [`DEPLOY.md`](../../operations/DEPLOY.md#coolify).

## Links

- [ADR-005](./ADR-005-supabase-mvp-postgres-selfhosted-v2.md): Supabase en el MVP.
- [ADR-007](./ADR-007-memory-decay-retention-encryption.md): la master key de la memoria.
- [`RUNBOOK.md`](../../operations/RUNBOOK.md): migraciones con confirmación.
