# ADR-041: Google Calendar de solo lectura, conectado desde el onboarding

## Estado

Aceptado (2026-12-13, dueño del producto). Pedido para la entrega del 18/12.

No cambia [ADR-032](./ADR-032-ingreso-con-google-y-recuperacion.md): el ingreso con Google
sigue siendo un ID token que solo dice quién es la persona. Extiende
[ADR-023](./ADR-023-calendar-event-model.md) con el origen de un evento.

## Fecha

2026-12-13

## Contexto

El onboarding es donde la persona le da a Ynara lo que necesita para todo lo demás. Quien
entra con Google espera lo que hacen Notion y otras apps: que su calendario aparezca solo,
sin cargar nada a mano. Con el calendario adentro, Hoy, Agenda y el chat trabajan sobre el
día real de la persona desde el primer minuto.

Hoy no se puede: el ID token de ADR-032 no da acceso a ningún dato de Google. Leer el
calendario pide una autorización aparte, con un permiso propio, y un token que el backend
guarda para seguir leyendo.

Límites de Google que condicionan la decisión:

- Leer eventos es un permiso **sensible**. Una app pública que lo pide pasa por la
  verificación de Google, que pide justificar cada permiso y no llega para el 18/12.
- Con la app en **Testing**, solo autorizan hasta 100 usuarios cargados a mano y la
  autorización vence a los 7 días.
- Con la app **publicada sin verificar**, autoriza cualquiera, pero ve la pantalla «Google
  no verificó esta app» y tiene que elegir seguir.

## Decisión

### D1 — Autorización aparte del ingreso, con el flujo de código

- El front usa el cliente de código de Google Identity Services
  (`google.accounts.oauth2.initCodeClient`, en popup) con un único permiso:
  `https://www.googleapis.com/auth/calendar.events.readonly` (ver los eventos). Es el más
  chico que alcanza; no se pide `calendar.readonly` ni nada de escritura.
- Google le devuelve al front un código de un solo uso, que el front manda a
  `POST /v1/integrations/google-calendar`. El backend lo canjea en
  `https://oauth2.googleapis.com/token` con `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` y
  `redirect_uri=postmessage`, y recibe el access token y el refresh token.
- Si la respuesta no trae el permiso pedido (la persona lo destildó), 422
  `calendar_scope_missing` y no se guarda nada.
- Si Google no devuelve refresh token (ya había autorizado antes), el backend responde 400
  `no_refresh_token`, no guarda nada y revoca lo recibido; el front repite el pedido con
  `prompt=consent`.
- Puede conectar cualquier cuenta, haya entrado con mail o con Google. A quien entró con
  Google se le sugiere su misma cuenta (`login_hint`).
- HTTP plano con `httpx`, sin SDK de Google.

### D2 — El token se guarda cifrado por usuario

- Tabla nueva `google_calendar_links`, 1:1 con `users` (`user_id` PK y FK con
  `ON DELETE CASCADE`), operativa, no sagrada:
  - `refresh_token_enc` (`BYTEA`): AES-256-GCM con una key derivada por usuario, igual que
    la memoria ([ADR-007](./ADR-007-memory-decay-retention-encryption.md) D3), pero con su propio `info` de
    HKDF (`ynara-google-calendar-v1:`) para que la key no sea la misma que la de la memoria.
  - `status` (`connected` | `revoked` | `error`), `last_synced_at`, `last_error` (un código,
    nunca un texto de Google) y `connected_at`.
- No se guarda el access token (vive una hora: se pide uno nuevo en cada sincronización),
  ni el mail ni el `sub` de la cuenta de Google conectada.
- El refresh token nunca sale del backend, ni en la API, ni en la exportación, ni en logs.

### D3 — Qué se importa

- Solo el calendario principal (`calendars/primary`), con `singleEvents=true` para que
  Google entregue cada repetición como un evento suelto: Ynara no traduce reglas de
  recurrencia de Google.
- Ventana: desde 7 días atrás hasta 90 días adelante. Tope de 2500 eventos por
  sincronización.
- De cada evento: el id, el estado, el título (`summary`; sin título queda «Sin título»), el
  inicio, el fin y la zona horaria. Un evento de día completo queda `all_day`. No se
  importan invitados, descripción, ubicación, links de videollamada ni adjuntos.
- `calendar_events` suma `source` (`ynara` | `google`, por defecto `ynara`) y `external_id`
  (el id de Google), con un índice único parcial sobre `(user_id, external_id)` donde
  `source = 'google'`. Cada sincronización hace upsert por ese par, borra los cancelados y
  borra los importados de la ventana que Google ya no devuelve.
- Un evento de día completo queda a las 00:00 del huso **del calendario de Google**
  (`timeZone` de `events.list`), no del perfil: la zona de la persona recién se guarda al
  final del onboarding y antes es `UTC`, lo que corría el día. Ese huso es también el
  `time_zone` de un evento al que Google no le manda uno. Cada sincronización corrige lo ya
  importado.
- Los importados de antes de la ventana (más de 7 días atrás) se conservan: la
  sincronización solo borra dentro de la ventana, así el historial no se pierde.

### D4 — Los eventos importados son de solo lectura en Ynara

- Aparecen en Hoy, en Agenda, en la búsqueda y en el contexto del chat como cualquier
  evento.
- `PATCH` y `DELETE` de un evento con `source = 'google'` responden 409 `event_read_only`.
  Las tools del agente que editan o borran eventos no los tocan y se lo dicen a la persona.
- Ynara no escribe nada en Google. Mandar eventos de Ynara a Google sería sacar datos de la
  persona hacia un tercero (regla 4a) y pide su propio ADR.

### D5 — Cuándo se sincroniza

- Al conectar, en el mismo pedido, con un tope de 10 segundos. Si no llega, la conexión
  queda guardada y la sincronización sigue en Celery.
- A pedido: `POST /v1/integrations/google-calendar/sync`, limitado por usuario.
- Sola: una tarea de Celery beat cada 30 minutos recorre las conexiones `connected` y `error`
  (esta última se reintenta; `revoked` no, hay que reconectar).
- Si Google responde `invalid_grant` (la persona revocó el acceso desde Google, o venció),
  la conexión pasa a `revoked`, los eventos importados se quedan y la app ofrece
  reconectar.

### D6 — Desconectar, borrar y exportar

- `DELETE /v1/integrations/google-calendar` revoca el token en
  `https://oauth2.googleapis.com/revoke` (si Google no responde, se sigue igual), borra la
  conexión y borra los eventos importados.
- Borrar la cuenta hace lo mismo: revoca primero y después borra todo en cascada.
- La exportación de la cuenta suma el estado de la conexión (sin el token) y `source` en
  cada evento, con su espejo en Zod.

### D7 — Contrato

| Método y ruta | Respuesta |
|---|---|
| `GET /v1/integrations/google-calendar` | `{available, connected, status, last_synced_at, imported_count}` |
| `POST /v1/integrations/google-calendar` `{code}` | El mismo estado. 404 si no está disponible, 400 `invalid_code`, 422 `calendar_scope_missing`, 502 si Google no responde |
| `POST /v1/integrations/google-calendar/sync` | El mismo estado. 409 si no hay conexión, 429 por el límite |
| `DELETE /v1/integrations/google-calendar` | 204 |

`available` es `true` solo si el backend tiene `GOOGLE_CLIENT_ID` y `GOOGLE_CLIENT_SECRET`.
`GET` responde siempre 200 (con `available: false` si falta alguno); solo `POST` y `POST /sync`
dan 404 cuando no está disponible, y `DELETE` igual limpia lo local. Conectar y desconectar
tienen un límite por usuario, como la sincronización.
El front muestra el paso y el control solo con `available` y con
`NEXT_PUBLIC_GOOGLE_CLIENT_ID`; no hace falta otra variable de build.

### D8 — En la interfaz

- **Onboarding:** después de crear la cuenta, un paso «Traé tu calendario» con «Conectar
  Google Calendar» y «Ahora no». Dice qué se lee (tus eventos, solo para verlos), que no se
  escribe nada y que se desconecta desde Vos.
- **Vos:** en «Tus datos», el estado de la conexión, cuándo se actualizó, «Actualizar» y
  «Desconectar», o «Reconectar» si quedó `revoked`.
- **Agenda y Hoy:** un evento importado se marca como de Google y su hoja no ofrece editar
  ni borrar.

## Consecuencias

- La persona ve su día real desde el onboarding, y el chat puede contestar sobre su agenda
  de Google sin que cargue nada.
- Aparece un secreto nuevo, `GOOGLE_CLIENT_SECRET`, que se carga en el backend, y la API de
  Google Calendar se habilita en el proyecto de Google Cloud.
- Hasta la verificación de Google, quien conecta ve la pantalla de app no verificada. Para
  el 18/12 la app se publica sin verificar y se avisa de esa pantalla.
- Los eventos importados pueden estar hasta 30 minutos atrasados respecto de Google, salvo
  que la persona toque «Actualizar».
- El `/revoke` de Google invalida el grant entero de esa cuenta de Google para este cliente
  OAuth, no solo el token enviado. Si la misma cuenta de Google está conectada en dos
  cuentas de Ynara, revocar en una corta también la otra: queda `revoked` y ofrece
  reconectar. Se revoca igual cuando no se guarda nada (`no_refresh_token`,
  `calendar_scope_missing`), para no dejar grants vivos sin dueño. Al reconectar sobre una
  conexión vieja no se revoca el token anterior: con la misma cuenta de Google se llevaría
  puesto el recién recibido.
- Una migración no sagrada: la tabla nueva y dos columnas en `calendar_events`.

## Alternativas descartadas

- **Pedir el calendario en el mismo popup del ingreso.** Obliga a pasar del ID token de
  ADR-032 al flujo de código para todos, y quien solo quiere entrar ve un permiso sensible.
  El paso aparte deja entrar sin calendario.
- **Sincronización en dos sentidos.** Saca datos de Ynara hacia Google (regla 4a) y suma
  conflictos de edición. Queda para después del 18/12, con ADR propio.
- **Notificaciones push de Google (`watch`).** Piden un dominio verificado y renovar
  canales; el beat de 30 minutos alcanza para la entrega.
- **Traducir la recurrencia de Google a `recurrence`.** `singleEvents=true` evita mapear
  RRULE, EXDATE y las excepciones de Google, a cambio de guardar una fila por repetición
  dentro de la ventana.

## Implementación

1. Backend: migración, modelo, cifrado del token, cliente HTTP de Google, servicio de
   sincronización, endpoints, tarea de beat, 409 en eventos importados, borrado y
   exportación, catálogos y tests con Google simulado.
2. Web: hooks y esquemas en `core` y `shared-schemas`, el paso del onboarding, el control en
   Vos, la marca en Agenda y Hoy, y los mocks.
3. Mateo: habilitar la API de Calendar, sumar el permiso a la pantalla de consentimiento,
   publicar la app y cargar `GOOGLE_CLIENT_SECRET`. La prueba con una cuenta real la hace él.

## Links

- [ADR-023](./ADR-023-calendar-event-model.md) — modelo de eventos.
- [ADR-032](./ADR-032-ingreso-con-google-y-recuperacion.md) — ingreso con Google.
- [ADR-007](./ADR-007-memory-decay-retention-encryption.md) — cifrado por usuario.
- [Elegir los permisos de la API de Calendar](https://developers.google.com/workspace/calendar/api/auth)
- [Verificación de permisos sensibles](https://developers.google.com/identity/protocols/oauth2/production-readiness/sensitive-scope-verification)
- [Audiencia de la app](https://support.google.com/cloud/answer/15549945)
