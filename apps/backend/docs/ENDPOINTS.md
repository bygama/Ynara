# ENDPOINTS.md — Catálogo de endpoints

> Por cada endpoint: método+path, descripción, request schema,
> response schema, permisos, rate limit, modo que lo usa.

## Deploy del diseño nuevo (PR 2)

Orden: **migración → API → web**. La migración `20261212_1200_tasks_mode_priority_reminder_done`
es aditiva (columnas nuevas con default y un valor de enum), así que la API vieja convive
con ella; la web nueva necesita la API nueva (`POST /v1/tasks`, `PATCH` parcial, rango de
`/v1/events`, `preferences`, `memory_refs`).

Vuelta atrás: apagar la web nueva alcanza mientras nadie haya cerrado un recordatorio.
Una web o una API **viejas no conocen el estado `done`** de los recordatorios: con uno
cerrado desde la web nueva, su listado y el export de la cuenta fallan al validarlo.
Volver atrás la API exige correr el `downgrade` de esa migración (los `done` pasan a
`cancelled`, con pérdida de la prioridad y el modo de las tareas).

## /v1/health

- **GET** `/v1/health` — **liveness**: el proceso está vivo. No toca dependencias.
  - Request: ninguno.
  - Response: `{ "status": "ok", "version": "0.1.0" }` (siempre 200 si responde).
  - Permisos: público. Sin throttling aplicativo (no hay rate-limit por minuto).
- **GET** `/v1/health/ready` — **readiness**: pinga DB y Redis.
  - Request: ninguno.
  - Response 200: `{ "status": "ready", "version": "0.1.0", "checks": { "database": { "ok": true }, "redis": { "ok": true } } }`.
  - Response 503 (degraded): mismo shape, `status: "degraded"` y la dependencia caída con `{ "ok": false, "error": "<ClaseDeExcepción>" }`. El error es **solo el nombre de la clase**, nunca el connection string (regla #2 / #4).
  - Permisos: público. Sin throttling aplicativo (no hay rate-limit por minuto).
  - Uso: el orquestador no rutea tráfico mientras devuelva 503.

## /v1/modes

- **GET** `/v1/modes` — catálogo de modos declarados en `ynara.config.json[modes]`.
  - Request: ninguno.
  - Response 200: `{ "modes": [ { "id": "productividad", "model": "agente", "memory_layers": ["semantic", "episodic"], "tools_enabled": ["calendar", "reminder", "memory", "task"], "tone": "neutro-eficaz" }, … ], "auto_mode_enabled": false }`. Los modos vienen en **orden de declaración** de la config (el orden del Mode Switcher). `id` es uno de `productividad | estudio | bienestar | vida | memoria`. `model` es el alias de modelo del modo (ADR-028 D9): `agente` para productividad y memoria, `conversacional` para estudio, bienestar y vida. Sigue siendo un `string` (mismo tipo que cuando traía el modelo concreto): el contrato no fija la lista de valores, y nunca trae el id de modelo del proveedor.
  - Permisos: **público** (mismo tier que `/health`). Es metadata de producto, no datos de usuario; los mismos campos ya viajan en el bundle del front. Sin rate-limit.
  - `auto_mode_enabled`: si el clasificador de `mode: "auto"` del chat está prendido (`MODE_CLASSIFIER_ENABLED`, prendido por default, [ADR-035](../../../docs/architecture/adrs/ADR-035-modo-automatico-por-pedido.md) D7). El cliente ofrece «Automático» solo con `true`. Campo nuevo: Zod lo lee como opcional y un backend sin el campo cuenta como apagado (`isAutoModeEnabled` de `@ynara/core/features/modes`).
  - Uso: pensado como fuente **server-driven** del Mode Switcher del front (cambiar los modos sin rebuild); el front mapea cada `id` a su label/gradiente local. Web lo lee solo por `auto_mode_enabled` (`getModes` de `@ynara/core/features/modes`, `AutoModeFlag` en `apps/web/src/features/chat/autoMode.ts`); la lista de modos la sigue sacando de `ynara.config.json` en build (`apps/web/src/lib/modes.ts`, con `model: z.string()`).

## /v1/auth

JSON-only (sin OAuth2 form / `python-multipart`). Contrato + decisiones de
seguridad en el docstring de [`../app/api/v1/auth.py`](../app/api/v1/auth.py).

- **POST** `/v1/auth/register` — crea un usuario con email + password.
  - Request: `RegisterRequest = { email: EmailStr, password: string (10..128, al menos 1 letra y 1 número, no común ni igual al email), display_name?: string (<=40), invite_code?: string (<=32) }`.
    `extra: forbid` (campos como `is_ephemeral` / `retention_sensitive_days` NO
    son seteables desde el wire: el request no hereda de `UserBase`, se evita el mass-assignment).
  - Response 201: `UserOut` (incluye `id` / `created_at` / `updated_at`; **nunca**
    `password_hash`). El `email` se persiste normalizado (`strip().lower()`).
  - **Registro por invitación** (`AUTH_INVITE_REQUIRED`, default `false`): prendido, exige un `invite_code`
    con cupo, activo y sin vencer, y descuenta un uso en la **misma transacción** del
    alta (un `UPDATE` condicional, sin carreras: el último cupo lo gana un solo
    registro). Se valida antes del alta: si después falla (409), el uso vuelve. El
    código se normaliza (`strip().upper()`). Con la exigencia apagada (dev, tests), el
    `invite_code` se ignora.
  - Response 403: sin un código usable. `{ "detail": { "code", "message" } }` con
    `code` ∈ `invite_required` (no vino o vino en blanco), `invite_invalid` (no existe o
    está dado de baja, sin distinguir), `invite_exhausted` (sin cupo), `invite_expired`
    (vencido). `message` es un texto neutro de respaldo; el cliente elige el copy por
    `code`. Ni el código ni el email vuelven en la respuesta.
  - Response 409: email ya registrado (`{ "detail": "email ya registrado" }`). Con el
    registro por invitación prendido, solo lo ve quien trae un código usable.
  - Response 422: validación (password corto, email malformado, `invite_code` de más
    de 32 caracteres, etc.). Como en todos los 422 de la API, cada error trae solo
    `type`, `loc`, `msg` y `ctx`: **nunca** el `input`, así que ni la contraseña ni el
    código vuelven (regla #4, `app/core/validation_errors.py`). Un body que no es JSON
    también da 422, no 500.
  - El 409 **revela que el email existe**: es un trade-off de enumeración
    **consciente y aceptado** en un despliegue mono-tenant (el alternativo —aceptar
    siempre + mail de "ya tenés cuenta"— exige infra de mail que el MVP no tiene).
- **POST** `/v1/auth/token` — verifica credenciales y devuelve un access token JWT.
  - Request: `LoginRequest = { email: EmailStr, password: string }`. `password`
    **sin** `min/max_length` a propósito: un 422 por longitud sería un oráculo de
    formato; login solo distingue 200 / 401.
  - Response 200: `TokenOut = { access_token: string, token_type: "bearer", refresh_token: string }`.
    En `/token` (y en `/refresh`) el `refresh_token` **siempre** viene poblado. Los dos
    tokens llevan `sid` (la familia) y `sep` (la época de sesión de la cuenta, ADR-032 D5).
  - Response 401: credenciales inválidas. **MISMO** 401 (status + `detail` +
    `WWW-Authenticate: Bearer`) para email inexistente y para password incorrecto
    (anti-enumeración); además timing-safe (dummy hash en el camino "email
    inexistente"). **NUNCA** un 404.
- **POST** `/v1/auth/google` — entra con una cuenta de Google (ADR-032 D1 y D2).
  - Sin `GOOGLE_CLIENT_ID` configurado responde **404** (la ruta no existe para el cliente).
  - Request: `GoogleSignInRequest = { credential: string (1..8192) }`, el ID token que
    devuelve Google Identity Services. `extra: forbid`; el 422 no devuelve el token.
  - El token se verifica en el backend (`app/core/google_id_token.py`): firma RS256
    contra las claves públicas de Google (cache según `Cache-Control`, refetch como
    mucho una vez por minuto), `aud` igual al Client ID, `iss` de Google,
    `email_verified` en `true` y `exp`/`iat` con 60 s de margen. Cada token sirve una
    sola vez: su `jti` (hasheado) se marca en Redis con `SET NX` hasta que vence.
  - Orden: rate-limit (429) → verificación (401 / 503) → marca del `jti` (401 si ya se
    usó, 503 si Redis no responde) → resolución de la cuenta:
    1. Hay un usuario con ese `google_sub` → entra.
    2. Hay un usuario con ese email: si ya tiene otro `google_sub`, **409**
       `google_account_conflict`. Si es admin, o Google no responde por ese mail (solo
       `gmail.com` / `googlemail.com`, o cuentas de Workspace con `hd`), **409**
       `google_link_requires_password`. Si no, **se une**: guarda el `google_sub`,
       borra la contraseña y los tokens de dispositivo y sube la época de sesión (se
       cortan las sesiones abiertas). La respuesta trae `account_linked: true`.
    3. No hay usuario → crea uno sin contraseña.
  - Response 200: `GoogleTokenOut = { access_token, token_type: "bearer", refresh_token, account_linked: bool }`,
    con `sid` y `sep` como `/token`.
  - Response 401: token inválido, vencido, de otra app o ya usado. **Mismo** 401 para
    todos los casos, con `WWW-Authenticate: Bearer`.
  - Response 409: `{ "detail": { "code", "message" } }` con los dos `code` de arriba;
    el cliente elige el copy por `code`.
  - Response 503: no hay claves de Google para verificar, Redis no responde (la marca
    del `jti` o la época falla cerrado) o se agotaron los reintentos por un choque de
    único entre dos altas simultáneas.
  - Ignora `AUTH_INVITE_REQUIRED`: la entrada con Google no pide código.
  - El token se marca como usado antes de resolver la cuenta: después de un 409 o un 503,
    el cliente tiene que pedirle a Google una credencial nueva para reintentar.
  - Al unir una cuenta también se borra su código de recuperación pendiente (ADR-034).
  - Límite aceptado: el mail se compara normalizado (`strip().lower()`), sin canonicalizar
    las variantes de Gmail (puntos, `+etiqueta`, `googlemail.com`). Quien se registró con
    una variante distinta de la que devuelve Google termina con una cuenta nueva.
  - Límite aceptado: el rate-limit por IP cuenta también los ingresos que salen bien, así
    que muchas personas detrás de la misma IP (un aula con NAT) pueden ver un 429.
- **POST** `/v1/auth/password/forgot` — pide el código para recuperar la contraseña
  ([ADR-034](../../../docs/architecture/adrs/ADR-034-recuperar-la-contrasena-por-mail.md) D2).
  - Request: `PasswordForgotRequest = { email }`, `extra: forbid`.
  - Response 202 sin body, **siempre igual** exista o no la cuenta: la request no la busca,
    solo encola la task `workflows.send_password_reset_mail` con el mail normalizado (con
    un `argsrepr` fijo que no lo muestra, sin guardar resultado y con vencimiento a los 30
    minutos). La task decide:
    - cuenta con contraseña, no admin ni efímera: genera el código, guarda su hash y manda
      el mail con el código (vale 30 minutos; pedir otro reemplaza al anterior);
    - cuenta sin contraseña y con Google: manda un mail que dice que entra con Google;
    - admin, efímera o mail desconocido: no manda nada;
    - la contraseña cambió después del pedido: no manda nada. El mensaje lleva la hora del
      pedido y se compara con la del último cambio (`auth:password_reset_cut:<user_id>`).
  - Response 503: `MAIL_BACKEND=off`, o el broker no responde. El broker es el mismo Redis
    del rate-limit: si Redis cae, el rate-limit deja pasar (fail-open) pero no se puede
    encolar, así que la respuesta es 503 y no sale ningún mail. Un 503 por el broker igual
    gasta uno de los 3 pedidos del mail (límite aceptado).
  - Deploy: el worker con esta task sube antes de prender `MAIL_BACKEND=smtp` en la api. Un
    worker que no la conoce loguea el mensaje entero, con el mail. Igual con la hora del pedido
    en el mensaje: un worker anterior no la acepta y no sale ningún código hasta que se
    actualice. Por lo mismo, nunca
    `DEBUG` en el logger `celery` en prod, y `celery inspect active` muestra el mail.
  - El mail sale por SMTP con STARTTLS (`MAIL_*`, `app/services/mail.py`), desde el worker,
    con la sesión de DB ya cerrada. Ni el mail ni el código van a logs: un error de SMTP se
    loguea con su tipo y el id de la cuenta.
- **POST** `/v1/auth/password/reset` — restablece la contraseña con el código que llegó por
  mail ([ADR-034](../../../docs/architecture/adrs/ADR-034-recuperar-la-contrasena-por-mail.md) D4).
  - Request: `PasswordResetRequest = { email, code: string (1..32), new_password }`,
    `extra: forbid`. `code` son 8 caracteres de un alfabeto de 31 sin ambiguos; se ignoran
    mayúsculas, espacios y guiones. `new_password` sigue las reglas del register (422 si
    no; el 422 no devuelve el valor).
  - El código vale 30 minutos y acepta 5 intentos: en Redis se guarda solo su SHA-256 y
    los intentos, y un script Lua compara y borra en un paso. Algo sin forma de código no
    gasta un intento.
  - Response 204: guardó la contraseña nueva, cortó todas las sesiones (sube la época,
    ADR-032 D5) y limpió el bloqueo del login de ese mail desde esa IP. No devuelve
    tokens: después se entra con `/token`.
  - Response 400: `{"detail": "codigo invalido o vencido"}`, el **mismo** para mail
    desconocido, cuenta sin contraseña o de un admin, código incorrecto, vencido o ya
    usado.
  - Response 503: Redis no responde (el código falla cerrado). Da 503 exista o no la
    cuenta: con un código con forma, Redis se consulta siempre. La contraseña no cambia,
    pero si lo que falló fue el corte de las sesiones el código ya se gastó y hay que
    pedir otro.
- **POST** `/v1/auth/password/change` — cambia la contraseña con la sesión iniciada.
  - Request: `PasswordChangeRequest = { current_password: string, new_password }`,
    `extra: forbid`. `current_password` va sin topes de largo, como en `/token`;
    `new_password` sigue las reglas del register.
  - Response 200: `TokenOut` con `sid` y `sep` nuevos. Sube la época de sesión (ADR-032 D5):
    se cortan **todas** las sesiones, también los tokens de la que lo pide, que sigue con los
    de la respuesta. El cliente tiene que guardarlos antes de hacer otro pedido.
  - También da de baja los dispositivos con avisos (`device_tokens`) y borra el código de
    recuperación pendiente, también uno que esté en la cola. El servidor no sabe cuál es el
    dispositivo que lo pide, así que da de baja también el suyo: la pantalla tiene que volver a
    mandar su suscripción (`POST /v1/push/subscriptions`) después del 200.
  - No cuenta como volver a entrar: los tokens nuevos conservan el `auth_time` de la sesión (ver
    `/refresh`).
  - Response 401: sin token, token inválido o vencido, o una sesión que otra ya cortó. Se
    compara contra la fila bajo lock: de dos cambios a la vez, el segundo no pasa, aunque
    Redis no haya avisado.
  - Response 403: `{ "detail": "contrasena incorrecta" }`, el **mismo** si la actual no
    coincide o si la cuenta no tiene contraseña. No es 401: el front lo trataría como sesión
    vencida.
  - Response 422: la nueva no cumple las reglas o incluye el mail (`loc` =
    `["body", "new_password"]`), sin devolver el valor.
  - Response 503: sin Redis; la contraseña no cambia. Si ya no respondía al contar el intento,
    el 503 sale antes de mirar la contraseña actual: no dice si estaba bien.
  - Permisos: **usuario autenticado** (su propia identidad).
- **POST** `/v1/auth/password/set/challenge` — desafío para crear una contraseña en una
  cuenta que entra con Google.
  - Request: sin body. Response 200: `PasswordChallengeOut = { nonce: string }`, que la web le
    pasa a Google al pedir el ID token. Vale 5 minutos, sirve una vez y tiene su propia key
    (`auth:password_challenge:<user_id>`): no confirma el borrado de la cuenta, ni al revés.
  - Response 403: la cuenta ya tiene contraseña o no está unida a Google. 503: sin
    `GOOGLE_CLIENT_ID` o sin Redis. 401 como en `/me`. Sin rate-limit (pisa una sola key).
- **POST** `/v1/auth/password/set` — crea la contraseña (ADR-032 D4), confirmada con Google.
  - Request: `PasswordSetRequest = { google_credential: string (1..8192), new_password }`,
    `extra: forbid`. `google_credential` es un ID token **nuevo** de la misma cuenta de
    Google, pedido con el `nonce` del desafío: con la sesión sola, un access robado
    alcanzaría para ponerle una contraseña a la cuenta y quedarse con ella.
  - Response 200: `TokenOut`; mismo corte de sesiones que `/password/change`. La cuenta sigue
    unida a Google: después se entra de las dos formas.
  - Response 403: `{ "detail": "confirmacion con google invalida" }` si el token no es válido,
    es de otra cuenta, ya se usó o no trae el desafío vigente, o si la cuenta ya tiene
    contraseña.
  - Response 401 / 422 como en `/password/change` (un 422 no gasta el desafío). Response 503:
    sin verificador, sin las claves de Google o sin Redis.
  - Permisos: **usuario autenticado** (su propia identidad).
- **POST** `/v1/auth/sessions/revoke-others` — cierra la sesión en los otros dispositivos.
  - Request: `RevokeOtherSessionsRequest = { refresh_token: string (1..8192) }`, `extra: forbid`:
    el refresh vigente de **esta** sesión. Con un access robado solo, quien lo tiene se quedaría
    con una sesión renovable y echaría a la dueña.
  - Response 200: `TokenOut` para esta sesión, con el mismo corte (y la misma obligación de
    guardar los tokens) que `/password/change`.
  - Response 403: `{ "detail": "sesion no confirmada" }` si el refresh no es válido, ya rotó o es
    de otra sesión, de otra cuenta o de antes de un corte. No gasta un intento. No es 401: el
    cliente renovaría la sesión y repetiría el pedido con el refresh recién gastado.
  - Response 401: sin token, inválido, o una sesión ya cortada. Response 503: sin Redis; no se
    cerró ninguna.
  - Permisos: **usuario autenticado** (su propia identidad).
- **GET** `/v1/auth/me` — devuelve la identidad autenticada.
  - Request: ninguno (el `user_id` sale del JWT, `CurrentUser`).
  - Response 200: `UserOut` (incluye `id` / `email` / `display_name` /
    timestamps; **nunca** `password_hash` — no es campo del schema). Trae además
    `has_password` y `has_google` (cómo entra la cuenta, ADR-032 D3), sin exponer el
    hash ni el `google_sub`.
  - Response 401: sin token / token inválido / expirado (`get_current_user`); **y
    también** si el `sub` del token (válido) ya no tiene fila (user borrado, caso
    raro): es la **propia identidad** caduca, así que 401 con `WWW-Authenticate:
    Bearer` (re-autenticarse), **no** un 404. El aislamiento "ajena == inexistente
    → 404 sin oráculo" aplica a recursos de **otros** users, no a la identidad propia.
  - Permisos: **usuario autenticado** (su propia identidad).
- **POST** `/v1/auth/refresh` — rota el refresh token y emite un par nuevo.
  - Request: `{ refresh_token: string }`.
  - Response 200: `TokenOut = { access_token, token_type: "bearer", refresh_token }`
    (par nuevo; el `refresh_token` siempre viene poblado).
  - El par nuevo copia el claim `auth_time`: cuándo se entró de verdad, con `/token` o `/google`.
    Un refresh sin el claim (emitido antes de que existiera) deja su propio `iat`. Contra él mide
    `/v1/admin` la antigüedad de la sesión.
  - **Rotación single-use con reuse-detection a nivel familia (claim `sid`)** —
    el handler tiene 6 ramas:
    0. El `sid` del refresh ya pertenece a una familia revocada, **o** su `sub`
       tiene la marca de usuario revocado (`auth:revoked_user:<sub>`, la escribe
       `DELETE /v1/users/me`) → **401**. Las dos marcas salen de un solo `MGET`, sin
       leer la blocklist del `jti` (ese es el gate de las ramas 1-3).
    0-bis. **Identidad caduca**: el `sub` ya no tiene fila en `users` (cuenta
       borrada con `DELETE /v1/users/me`, típicamente desde otra sesión) → el
       mismo **401** uniforme, sin rotar. Es la segunda barrera para cuando Redis
       está caído y la marca de la rama 0 no se escribió o no se puede leer. Es una
       lectura por PK que va **antes** del gate atómico, así que el `jti` viejo no
       se consume. **Efecto lateral:** el refresh ahora **lee la base** en cada
       rotación; con Postgres caído responde **500** en vez de rotar (antes rotaba
       solo con Redis).
    0-ter. **Sesión cortada** (ADR-032 D5): el claim `sep` del refresh (época de
       sesión; sin el claim cuenta como 0) no coincide con `users.session_epoch` de
       la fila que leyó la rama 0-bis → **401**, sin rotar ni consumir el `jti`.
       Compara contra la base, así que corta aunque Redis esté caído. Los tokens que
       emiten las ramas 1 y 2 llevan la época de la fila. Si coincide pero la copia de la
       época en Redis quedó más alta que la fila (un corte que no se guardó), la baja: si no,
       el access nuevo daría 401. `/token` y `/google` hacen lo mismo.
    1. **first-use**: el gate atómico `revoke_if_absent` (SET NX EX) gana el
       claim → mintea un par nuevo (propaga el mismo `sid`) + setea un **grace
       marker** apuntando al `jti` del sucesor → **200**.
    2. **benign-retry** (dentro del grace `AUTH_REFRESH_REUSE_GRACE_SECONDS`,
       default 30s): el refresh ya rotado reaparece pero existe el grace marker
       → re-emite convergiendo en el **sucesor canónico** (**200**, idempotente);
       NO revoca la familia.
    3. **breach** (reuse fuera del grace): no hay grace marker → revoca la
       **familia entera** (`revoke_family(sid)`, TTL = vida completa del refresh)
       → **401**.
  - Response 401: token inválido, no es `type=refresh`, expirado, usuario revocado por
    el borrado de la cuenta (rama 0), `sub` sin fila en `users` (rama 0-bis), época de
    sesión vieja (rama 0-ter), **o** reuse fuera del grace (breach) que revoca la familia entera vía `sid` (ramas 0 y 3).
  - Permisos: **público** (el propio refresh token es la credencial).
- **POST** `/v1/auth/logout` — revoca la sesión activa (blocklist Redis).
  - Request: `{ refresh_token?: string }` (opcional) + `Authorization: Bearer <access>`.
  - Requiere un access token válido. Si el access trae `sid`, revoca la
    **familia entera** (`revoke_family(sid)`, TTL = vida completa del refresh):
    el refresh y **todos los access hermanos** de esa sesión quedan inválidos;
    otras sesiones (distinto `sid`) no se afectan. Además blocklistea el `jti`
    del access (y el del `refresh_token` si viene en el body) en Redis con TTL =
    vida restante del token (self-expire) — los `revoke` por `jti` individual
    quedan como compat para tokens pre-#142 sin `sid`. Un token blocklisteado, de
    una familia revocada o de un usuario revocado (cuenta borrada, ver
    `DELETE /v1/users/me`) da 401 en `get_current_user`. También un access con `sep`
    menor que la copia de la época en Redis (`auth:user_epoch:<sub>`, ADR-032 D5), que
    se lee en el mismo `MGET`; sin copia, o con Redis caído, no se compara.
  - Response **204** No Content (sin body). **Best-effort / idempotente**: llamar
    logout dos veces es inocuo.
  - **fail-open**: si Redis está caído, la revocación se desactiva (degrada al
    baseline JWT-stateless); el token vale hasta su `exp`.
  - Permisos: **usuario autenticado**.
- Permisos: `register` / `token` / `google` / `password/forgot` / `password/reset` / `refresh` son **público** (punto de entrada de
  auth); `me`, `logout`, `password/change`, `password/set` (y su desafío) y
  `sessions/revoke-others` requieren token.
- **Rate limit** — implementado en `app/core/ratelimit.py`, estado en Redis:
  - `POST /auth/token`: lockout por `(ip, sha256(email)[:32])` tras
    `AUTH_LOGIN_MAX_ATTEMPTS` (5) intentos en `AUTH_LOGIN_WINDOW_SECONDS` (900s),
    lockout `AUTH_LOGIN_LOCKOUT_SECONDS` (900s). El email **nunca** va crudo en
    las keys (se hashea). Anti-enumeración: el 429 llega al mismo nº de intentos
    exista o no el email.
  - `POST /auth/register`: por IP (`AUTH_REGISTER_MAX_ATTEMPTS` 10,
    `AUTH_REGISTER_WINDOW_SECONDS` 3600s).
  - `POST /auth/google`: por IP (`AUTH_GOOGLE_MAX_ATTEMPTS` 30,
    `AUTH_GOOGLE_WINDOW_SECONDS` 900s), antes de verificar el token.
  - `POST /auth/password/forgot`: por `sha256(email)[:32]`, sin la IP, para que nadie le
    llene la bandeja a otra persona (`AUTH_PASSWORD_FORGOT_MAX_ATTEMPTS` 3), y por IP
    (`AUTH_PASSWORD_FORGOT_IP_MAX_ATTEMPTS` 10), en `AUTH_PASSWORD_FORGOT_WINDOW_SECONDS`
    (3600s), exista o no la cuenta. Primero la IP: si ya pasó su tope, el POST no suma en
    el del mail, así una sola IP no le gasta los pedidos a nadie. Límite aceptado: quien
    pasa el chequeo de IP puede gastar los 3 pedidos de un mail ajeno, y la persona espera
    a la ventana siguiente.
  - `POST /auth/password/reset`: por `(ip, sha256(email)[:32])`, como el login
    (`AUTH_PASSWORD_RESET_MAX_ATTEMPTS` 10), y por IP
    (`AUTH_PASSWORD_RESET_IP_MAX_ATTEMPTS` 30), en `AUTH_PASSWORD_RESET_WINDOW_SECONDS`
    (3600s). Cada POST suma en los dos, exista o no la cuenta.
  - `POST /auth/password/change` y `POST /auth/password/set`: comparten 5 intentos cada 900s
    por sesión (`user_id` + `sid`) y 15 por cuenta, acertados o no (los 422 de Pydantic no
    llegan). `POST /auth/sessions/revoke-others`: aparte, 10 cada 3600s por sesión y 30 por
    cuenta. Una sesión que pasó su tope no suma en el de la cuenta: quien robó una no bloquea a
    la dueña en otra. Son constantes de `app/core/ratelimit.py`, no variables de entorno.
  - `POST /auth/refresh`: por `(ip, sub)` (`AUTH_REFRESH_MAX_ATTEMPTS` 30,
    `AUTH_REFRESH_WINDOW_SECONDS` 900s) — más permisivo que el login (rotación
    legítima frecuente). El 429 va DESPUÉS de validar firma + `sub`, así no
    introduce oráculo.
  - Al pasar el umbral responde **429** con header `Retry-After`.
  - **fail-open**: si Redis cae, el rate-limit se desactiva (auth sigue
    funcionando, sin throttling aplicativo). La excepción son `password/change`,
    `password/set` y `sessions/revoke-others`, que dan **503**.
- **Log**: cambiar, crear o recuperar la contraseña, unir la cuenta con Google y cerrar las otras
  sesiones dejan una línea `security_event: type=… user_id=…`, sin mail, IP ni dispositivo.

## /v1/onboarding

Endpoint dedicado del intake de onboarding (ADR-026). Persiste las prefs **operativas**
(`display_name` + `interested_modes` + `a11y`) en `users` y marca `onboarding_completed`.
Contrato + decisiones en [`../app/api/v1/onboarding.py`](../app/api/v1/onboarding.py) y el
mirror Pydantic en [`../app/schemas/onboarding.py`](../app/schemas/onboarding.py).

- **POST** `/v1/onboarding` — completa el onboarding (intake operativo).
  - Request: `OnboardingIntake = { display_name: string (<=40), interested_modes: Mode[] (>=1), a11y: { text_size: "sm"|"md"|"lg", high_contrast: bool, motion: "auto"|"reduce"|"normal" }, mood?: string[] (<=2), mood_free_text?: string|null (<=160), about?: { dedication: "estudio"|"trabajo"|"ambos"|"otro"|null, study_what: string (<=200), work_what: string (<=200), purpose: string (<=200), interests: string (<=200) }|null }`. `extra: forbid`. **Routing ADR-026 §2**: solo lo **operativo** (`display_name` + `interested_modes` + `a11y`) se persiste — en `users.display_name` + `users.preferences` (JSONB). `mood`/`mood_free_text`/`about` son **memory-bound** (SAGRADO, regla #3): se siembran en memoria (hechos semánticos, y `dedication` como preferencia).
  - Response 200: `OnboardingOut` = `UserOut` más `facts_saved: int`, `facts_failed: int` y `facts_skipped: "paused"|"already_saved"|null` (ver abajo). `UserOut` (incluye `id` / `email` / `display_name` / `onboarding_completed: true` / `preferences: { interested_modes, a11y }` / timestamps; **nunca** `password_hash`). `preferences` viaja como `dict` RAW (las filas pre-onboarding tienen `{}`; el FE le da forma con Zod).
  - **Qué se guardó en memoria.** El seed es best-effort: si falla el embedder, lo operativo se guarda y el 200 sale igual. `facts_saved` y `facts_failed` cuentan los hechos y la dedicación de **este** pedido, sin contenido. La dedicación no usa el embedder: se puede guardar aunque fallen todos los hechos, así que el fallo se mira en `facts_failed`, no en `facts_saved: 0`. `facts_skipped`: `"paused"` si la memoria está en pausa (`preferences.memory_paused`): no se guarda **nada** y se puede reenviar sin la pausa; `"already_saved"` si queda guardado algún hecho sembrado en un envío anterior: reenviar no los cambia. Los hechos se guardan **todos o ninguno**: si uno falla cuentan todos en `facts_failed`, no queda ninguno y reenviar los guarda. Si la persona los borró todos, de a uno o con toda la memoria (`POST /v1/memory/wipe`), reenviar los vuelve a guardar; la dedicación, también.
  - Response 401: sin token / token inválido / expirado, **o** el `sub` válido ya no tiene fila (identidad propia caduca, mismo criterio que `/v1/auth/me`; **nunca** 404).
  - Response 422: `interested_modes` vacío (`>=1`) o con un modo fuera del enum `Mode`, `a11y` mal formado, `display_name` > 40, o campo extra.
  - **Idempotente** (upsert natural): re-llamar (re-onboarding) **pisa** `display_name`, `interested_modes` y `a11y`, y deja `onboarding_completed=true`. El resto de `preferences` (los ajustes de «Vos»: tema, voz, pausa de la memoria) se **conserva**: el onboarding mergea sobre lo guardado.
  - Permisos: **usuario autenticado** (su propia identidad, Bearer del draft). **Sin rate-limit** (mismo criterio que `PATCH /v1/users/me` / `/v1/devices`: write de bajo costo sobre la propia fila). Tabla `users` (operativa, **no** sagrada).

## /v1/users

- **PATCH** `/v1/users/me` — update parcial del perfil propio.
  - Request: `UserUpdate = { display_name?: string (<=40), onboarding_completed?: bool, time_zone?: string (huso IANA, p.ej. `America/Argentina/Buenos_Aires`), retention_sensitive_days?: int (30..365), preferences?: PreferencesPatch }`. Solo se aplican los campos **enviados con valor no nulo** (`exclude_none`); un PATCH sin campos es un no-op idempotente, y no se puede pisar con `null` un campo NOT NULL.
  - `PreferencesPatch = { theme?: "light"|"dark"|"system", a11y?: { text_size?: "sm"|"md"|"lg", high_contrast?: bool, motion?: "auto"|"reduce"|"normal" }, hands_free?: bool, speak_replies?: bool, voice_speed?: number (0.8..1.3), memory_paused?: bool, notify_reminders?: bool, notify_events?: bool, notify_daily?: bool, notify_events_lead_min?: 5|10|15|30|60, notify_daily_time?: string ("HH:MM", de 05:00 a 11:55, cada 5 minutos) }` (`extra: forbid`, también dentro de `a11y`). Se **mergea** sobre `users.preferences`: cambia solo lo que viene (`a11y` campo por campo; `null` = no tocar) y nunca pisa `interested_modes` ni otra clave del onboarding. `voice_speed` la usa `POST /v1/voice/speech`; `memory_paused` pausa la memoria (ver [/v1/chat](#v1chat)); `notify_*` prenden o apagan cada tipo de aviso por Web Push (ausentes valen `true`, ver [/v1/push](#v1push)); `notify_events_lead_min` es la anticipación del aviso de un evento (ausente vale 10) y `notify_daily_time` la hora local de «Tu día» (ausente vale `08:30`).
  - Response 200: `UserOut` (incluye `id` / `email` / `display_name` / `onboarding_completed` / `time_zone` / `retention_sensitive_days` / timestamps; **nunca** `password_hash`).
  - Response 401: sin token / token inválido / expirado, **o** el `sub` válido ya no tiene fila (identidad propia caduca, mismo criterio que `/v1/auth/me`; **nunca** 404).
  - Response 422: `retention_sensitive_days` fuera de `30..365`, `display_name` > 40, `time_zone` que no es un huso IANA (`ZoneInfo` no lo conoce; el error no devuelve el valor mandado), o `preferences` con una clave desconocida o un valor fuera de rango.
  - `time_zone` es el huso con el que el chat resuelve «mañana a las 10» y `/v1/suggestions` / `/v1/recap` arman el «hoy». La columna arranca en `UTC`; la web manda el huso del navegador al cerrar el onboarding y en cada inicio de sesión si difiere del guardado.
  - Permisos: **usuario autenticado** (su propio perfil). Tabla `users` (operativa, **no** sagrada); sin migración (columnas existentes).
- **GET** `/v1/users/me/export` — export JSON versionado de **todo** lo que el backend guarda de la persona.
  - Request: ninguno.
  - Response 200: `AccountExport = { "version": 1, "exported_at": <iso>, "profile": UserOut, "memory": MemoryExport, "sessions": [{ id, mode, started_at, ended_at }], "turns": [{ id, session_id, role, content, seq, created_at }], "events": CalendarEventOut[], "tasks": TaskOut[], "reminders": ReminderOut[], "devices": [{ id, platform, last_seen_at }], "google_calendar": { status, last_synced_at, connected_at } | null }`. `google_calendar` es el estado de la conexión con Google Calendar (ADR-041), **nunca** el token (`null` si nunca conectó) y cada evento de `events` trae su `source`. Todas las listas completas, sin paginar. Headers `Content-Disposition: attachment; filename="ynara-account-export.json"` y `Cache-Control: no-store`. Schema en [`../app/schemas/account_export.py`](../app/schemas/account_export.py); lógica en [`../app/services/account_export.py`](../app/services/account_export.py).
  - `memory` es exactamente el mismo `MemoryExport` de `GET /v1/memory/export` (3 capas descifradas, con su propio `version`). Ese endpoint no cambia.
  - `turns`: los turnos crudos **que todavía existan**, descifrados. Se borran al consolidar la sesión o 8 días después de su `ended_at`, así que lo normal es que vengan pocos o ninguno (la sesión sigue apareciendo en `sessions`).
  - Qué **no** viaja: `password_hash` e `is_admin` (no son campos de `UserOut`), el `token` de push de cada dispositivo (es una credencial de envío y un archivo descargable termina en lugares que no controlamos), el `updated_at` de los turnos (marca interna de la consolidación), los `created_at` / `updated_at` de sesiones, eventos, tareas, recordatorios y dispositivos (los `*Out` del wire no los exponen; una versión nueva del formato los puede sumar), `audit_log` (el rastro de auditoría de cada mutación de memoria: operación, capa, modo, tool de origen, si era sensible, fecha y un digest, sin el contenido, que ya viaja en `memory`), `admin_audit` (actividad de un operador en el panel interno, no datos de la persona) y el estado efímero de Redis.
  - Response 401: sin token / token inválido / expirado, **o** el `sub` válido ya no tiene fila (identidad propia caduca, mismo criterio que `/v1/auth/me`; **nunca** 404).
  - Response 429: **comparte el bucket** de `GET /v1/memory/export` (`MEMORY_EXPORT_MAX_REQUESTS` (5) por `MEMORY_EXPORT_WINDOW_SECONDS` (3600s), por `user_id`): las dos rutas descifran las mismas 3 capas, así que alternarlas no duplica el techo. `Retry-After` con la ventana; chequeado **antes** de tocar la DB; **fail-open** si Redis cae.
  - Solo lectura: no escribe `audit_log` (el export de memoria tampoco, y `audit_log` registra mutaciones de una capa de memoria) ni commitea. Queda un log con el `user_id` opaco y conteos por bloque (regla #4: nunca contenido).
  - Permisos: **usuario autenticado**, solo sus propios datos (todo filtra por el `user_id` del JWT).
- **POST** `/v1/users/me/delete-challenge` — pide el desafío para confirmar el borrado con Google (ADR-032 D6).
  - Request: sin body. Response 200: `DeleteChallengeOut = { nonce: string }`. La web le pasa el `nonce` a Google al pedir el ID token que confirma el borrado.
  - El `nonce` (`secrets.token_urlsafe`) se guarda en Redis por 5 minutos (`DELETE_CHALLENGE_TTL_SECONDS`), atado al `user_id` (`users:delete_challenge:<user_id>`, con el SHA-256 del `nonce` como valor). Pedir otro reemplaza al anterior.
  - Response 403: la cuenta no confirma con Google (tiene contraseña, o no está unida a Google) → `{ "detail": "confirmacion con google invalida" }`.
  - Response 503: sin `GOOGLE_CLIENT_ID` (el borrado tampoco podría confirmarse) o Redis no responde (el desafío falla cerrado).
  - Response 401: sin token / token inválido, o el `sub` ya no tiene fila.
  - Sin rate-limit: es un `SET` sobre una sola key por usuario, que se pisa. El intento de borrado sí cuenta en su bucket.
  - Permisos: **usuario autenticado**, solo su propia cuenta.
- **DELETE** `/v1/users/me` — borra la cuenta propia, **inmediato y total**. Si hay suscripciones vivas en Mercado Pago (`pending`, `authorized`, `paused`; ADR-043 D7), **primero** las da de baja allá, con o sin `BILLING_ENABLED`: si Mercado Pago falla, o hay una viva y no hay credenciales, **503** y no se borra nada (se puede reintentar). Si hay una conexión con Google Calendar (ADR-041 D6), **primero** revoca su token en Google (best-effort: si Google no responde, sigue) y después borra todo en cascada, conexión y eventos importados incluidos.
  - Request: `AccountDeleteRequest`, con **exactamente uno** de (ADR-032 D6); los dos o ninguno dan 422, y un campo mandado en `null` cuenta como mandado (también 422). `extra: forbid`.
    - `password`: la contraseña **actual**. Mismo trato que el `password` del login: sin `min_length` / `max_length` (un 422 por largo sería un oráculo de la política).
    - `google_credential` (1..8192): para una cuenta **sin contraseña unida a Google**. Un ID token nuevo de la misma cuenta de Google (`sub` igual al `google_sub`), pedido con el `nonce` de `POST /v1/users/me/delete-challenge`. Se verifica como en `POST /v1/auth/google`, el desafío se consume una sola vez (comparar y borrar atómico en Redis) y el `jti` queda marcado, así el token tampoco sirve después para entrar. Un token del login (sin `nonce`) no alcanza.
    - El método lo decide la cuenta: con contraseña solo vale `password`; sin contraseña y con Google, solo `google_credential`.
  - Qué se borra: un solo `DELETE` sobre `users` (Core, sin cargar relaciones ORM) + commit; el resto lo borra la base por `ON DELETE CASCADE`: las 3 capas de memoria, sesiones, turnos, agenda, tareas, recordatorios, dispositivos, uso del modelo (`llm_usage_daily`), `admin_audit` y **`audit_log`** (decisión documentada en [`../app/models/audit.py`](../app/models/audit.py): privacidad > compliance forense; el trigger de `audit_log` solo bloquea UPDATE). No escribe `audit_log` (se borraría en la misma transacción). Queda un log con el `user_id` opaco (regla #4).
  - Sesiones: tras el commit mueren **todas** de inmediato, en cualquier dispositivo. El handler escribe la marca de usuario revocado (`revoke_user`: `auth:revoked_user:<sub>` en Redis, TTL = `JWT_EXPIRE_MINUTES` + 300 s, la vida máxima de un access más un margen para un refresh concurrente con el borrado); todo request autenticado la lee en el mismo `MGET` que la blocklist del `jti` y la familia, y `/v1/auth/refresh` la lee en la rama 0. Desde el request siguiente, cualquier access o refresh de esa cuenta da **401**. La sesión actual además se revoca como en `POST /v1/auth/logout` (familia `sid` + `jti` del access); es redundante mientras la marca vive y la familia dura lo que el refresh.
  - Carrera conocida, **aun con Redis sano**: un request que ya pasó la auth **antes** del borrado y escribe **después** (un turno de `POST /v1/chat`, un `POST /v1/events`) puede responder **500** por la FK a `users` (la fila ya no está y no hay handler de `IntegrityError`). La ventana está acotada a la vida de ese request en vuelo: el siguiente request de cualquier sesión ya da 401.
  - Ventana con **Redis caído** (el store es fail-open). Ahí la marca no se escribe ni se lee, así que un access ya emitido sigue pasando la auth hasta su `exp` (`JWT_EXPIRE_MINUTES`, default 7 días). En esa ventana las lecturas de la identidad dan 401 (`/v1/auth/me`, este router, onboarding), las demás devuelven listas vacías y una escritura que inserta con ese `user_id` (`POST /v1/events`, `/v1/reminders`, `/v1/devices`, `/v1/chat` al abrir sesión) puede responder **500** por la FK a `users` (no hay handler de `IntegrityError`). La sesión no se renueva: `/v1/auth/refresh` igual da 401 porque el `sub` ya no tiene fila (rama 0-bis).
  - Response 204: sin cuerpo.
  - Response 503 `{ detail: { code: "billing_cancel_failed", message } }`: no se pudo dar de baja una suscripción en Mercado Pago (o hay una viva y no hay credenciales). No borra nada. Los demás 503 de este endpoint (Google, Redis) siguen con el `detail` de texto.
  - Response 403: la contraseña no coincide, o la cuenta no tiene contraseña → `{ "detail": "contrasena incorrecta" }`. Con `google_credential`: la cuenta no confirma con Google, el token no es válido, es de otra cuenta de Google, no trae el desafío vigente de este usuario o ya se usó → `{ "detail": "confirmacion con google invalida" }`. No borra nada. No es 401 a propósito: el front trata el 401 como sesión vencida.
  - Response 503: solo con `google_credential`, sin `GOOGLE_CLIENT_ID`, sin las claves de Google o sin Redis (el desafío y la marca del `jti` fallan cerrado). No borra nada. La contraseña no depende de Redis.
  - Response 401: sin token / token inválido / expirado, **o** el `sub` válido ya no tiene fila (identidad propia caduca, mismo criterio que `/v1/auth/me`; **nunca** 404).
  - Response 422: body ausente, sin ninguno o con los dos campos, con un campo en `null`, con un campo de más, con un tipo que no es string o con un `google_credential` vacío o de más de 8192. Los valores no se ecoan (handler de validación de `main.py`).
  - Response 429: bucket propio por `user_id`, `ACCOUNT_DELETE_MAX_REQUESTS` (5) por `ACCOUNT_DELETE_WINDOW_SECONDS` (3600s), vía `check_account_delete_rate_limit`. Cuenta **cada** intento, con la contraseña bien o mal (frena el brute force con un access robado). `Retry-After` con la ventana; chequeado **antes** de tocar la DB y bcrypt; **fail-open** si Redis cae.
  - Permisos: **usuario autenticado**, solo su propia cuenta (el `user_id` sale del JWT).

## /v1/chat

Dos endpoints: uno no-streaming (JSON) y uno SSE. Contrato + justificación en
[`../../../docs/planning/RESPUESTAS-CONTRATO-CHAT.md`](../../../docs/planning/RESPUESTAS-CONTRATO-CHAT.md).

- **POST** `/v1/chat` (no-streaming):
  - Request: `{ text: string (1..4000 chars), mode: Mode | "auto", session_id?: UUID, new_session_id?: UUID, drop_last_turns?: int (0..50, default 0), replace_stopped?: bool (default false), instruction?: "shorter" | "longer" | "continue", continue_after?: string (1..200 chars) }`. Un `text` vacío o de más de 4000 caracteres → 422.
  - `mode: "auto"` ([ADR-035](../../../docs/architecture/adrs/ADR-035-modo-automatico-por-pedido.md)):
    el backend elige el modo del mensaje. Primero `detect_crisis`: con señal, Bienestar
    sin llamar al modelo, con el clasificador prendido o apagado (salvo un reemplazo con
    `session_id`, `drop_last_turns` o `replace_stopped`: el protocolo se escribe en esa
    sesión, en su modo, y reemplaza ahí). Si no y con
    `MODE_CLASSIFIER_ENABLED` apagado (D7; el default es prendido), no se clasifica: responde el modo
    de la sesión del `session_id` o, sin sesión, `vida`. Prendido, una llamada corta al alias `conversacional`
    (`app/llm/mode_classifier.py`: sin razonamiento, 16 tokens, tope de 3 s) con el
    mensaje y, si el pedido trae `session_id`, el modo de esa sesión como pista. Si
    falla, se pasa del tope o responde algo que no es un modo, responde el modo de la
    sesión o, sin sesión, `vida`: el turno nunca falla por el clasificador. Si algún modo
    tiene un modelo propio en `LLM_PROVIDERS`
    ([ADR-044](../../../docs/architecture/adrs/ADR-044-un-modelo-por-modo.md) D2 y D3), la
    misma llamada recibe además los últimos 4 mensajes de la sesión abierta (500 caracteres
    de cada uno; nada si es de Bienestar) y dice, con 24 tokens, si el mensaje es delicado:
    lo delicado lo contesta el modelo base, que también cubre al propio si falla de entrada. Eso no sale en la respuesta. Sus tokens
    cuentan en el tope diario. Un modo explícito no se clasifica. Una sesión ajena o
    inexistente da 404 antes de clasificar. Si el `session_id` es una sesión abierta
    (de cualquier modo) que tuvo una respuesta a una crisis, no se clasifica: responde el
    modo de esa sesión, en esa sesión, hasta que termina
    ([ADR-038](../../../docs/architecture/adrs/ADR-038-automatico-sigue-el-hilo.md) D1).
    Cuenta la respuesta fija del protocolo y también una que escribió el modelo con una
    línea de ayuda (`is_crisis_reply`). Cuando el modo elegido abre otra sesión en la
    misma conversación (abajo), el primer turno de la nueva ve como historial los
    últimos 3 intercambios de la anterior, cada mensaje recortado a 600 caracteres; nada
    si alguno de los dos modos es Bienestar, si la anterior ya terminó o si tuvo alguna
    vez una respuesta a una crisis (D2). No se guarda en la sesión nueva. Si el modo lo
    eligió el clasificador, Estudio, Vida y Memoria responden un pedido de agendar
    pidiendo que se lo repitan; si no, señalan el botón de modo (D3).
  - `drop_last_turns` (regenerar y editar y reenviar): el turno reemplaza los últimos N intercambios de la sesión. El modelo no los ve en el historial y, si el turno nuevo se guarda, se borran de `conversation_turns` en la misma transacción (desde el N-ésimo turno del usuario contando desde el final; con menos, todos). Regenerar manda 1; editar la k-ésima pregunta desde el final manda k. `0` o ausente no borra nada. Un turno degradado no borra (reintentar no se come otro intercambio). Solo toca la sesión del pedido, ya validada para el usuario del JWT (una ajena da 404 sin borrar). Con `drop_last_turns > 0`, una sesión terminada (cerrada o inactiva, ver `session_id` abajo) da **409** `{ "detail": { "code": "session_ended", "message" } }` sin llamar al modelo ni borrar nada, en vez de abrir otra (el turno reemplaza mensajes de esa conversación); el cliente lo manda como un mensaje nuevo, sin `drop_last_turns`. El turno de crisis no da ese 409: abre otra sesión y el protocolo sale igual. Se borran exactamente los turnos que el modelo no vio al cargar el historial: un turno concurrente que entró en el medio queda. Los `seq` de la sesión nunca se reusan (el turno nuevo va después de los borrados), así la consolidación todavía en cola de un turno borrado no puede tomar la fila del que lo reemplaza. La memoria ya consolidada de los turnos borrados queda; la que todavía estaba en cola no escribe nada si la fila ya no está cuando la lee, y si la leyó antes del borrado, consolida igual (como cualquier turno ya consolidado). Lo que hicieron las tools de los turnos borrados (un evento creado, una tarea cambiada, un borrado) no se deshace (#632): el turno nuevo le dice al modelo qué se ejecutó, en el contexto del turno (`<turn_context>`, no en `text` ni en el historial cacheado), con tool, efecto e id (sin títulos ni horarios), para que verifique con las tools antes de rehacerlo (la persona pudo deshacerlo fuera del chat); y lo guarda adelante de sus propias acciones, así un segundo «Repetir» y los turnos siguientes lo siguen viendo. Solo se arrastran altas, cambios y bajas (ni errores, ni confirmaciones pendientes, ni el acuse de `memory.add`), juntadas por fila en su efecto neto: lo creado y borrado adentro de lo reemplazado no aparece, lo creado y cambiado queda como alta, lo cambiado y borrado como baja. Se arrastran a lo sumo las 16 entradas más recientes. Si alguno de los intercambios que reemplazaría tiene una respuesta a una crisis (la del protocolo o una del modelo con una línea de ayuda), da **409** `{ "detail": { "code": "turn_not_replaceable", "message" } }` sin llamar al modelo ni borrar nada: esa respuesta es la marca que retiene el modo de la conversación y hace sensible su resumen ([ADR-038](../../../docs/architecture/adrs/ADR-038-automatico-sigue-el-hilo.md) D1). El código no dice por qué. El cliente lo manda como un mensaje nuevo, sin `drop_last_turns` (`CHAT_TURN_NOT_REPLACEABLE_CODE` en `packages/shared-schemas/src/chat.ts`). Un turno de crisis que reemplaza no da ese 409. Fuera de 0..50 o no entero → 422.
  - `replace_stopped` («Mandar de nuevo» una pregunta detenida antes de su respuesta, #634): el turno detenido pudo quedar guardado o no (degradó, quedó vacío o se revirtió). Reemplaza el último intercambio de la sesión **solo si su pregunta es exactamente `text`** (el cliente manda el mismo texto que el pedido detenido); si no, no borra nada y el turno se agrega como cualquier otro. Así un turno detenido que no se guardó nunca se come el intercambio anterior. Fuera de eso se comporta como `drop_last_turns: 1`: sigue en la sesión y en su modo sin clasificar, da 409 `session_ended` sobre una sesión terminada y 409 `turn_not_replaceable` si el intercambio que reemplazaría tiene una respuesta a una crisis; el turno de crisis también lo respeta. Con `mode: "auto"`, si no hay qué reemplazar es un mensaje nuevo: se clasifica (puede abrir otra sesión en otro modo) y sobre una sesión terminada abre otra, sin 409. Junto con `drop_last_turns > 0` → 422.
  - `instruction` (el pedido de un botón del chat, #633): `"shorter"` y `"longer"` son «Repetir» más corta o más detallada; `"continue"` es «Seguir» después de detener una respuesta y va con `continue_after`, las últimas palabras que la persona leyó (se recortan los espacios; 1..200 caracteres). El texto que lee el modelo lo arma el backend (`app/llm/prompts/instructions.py`) y va al final del contexto del turno actual (`<turn_context>`), no en el mensaje de la persona: `text` es la pregunta como la ve ella y es lo único que se guarda en `conversation_turns` (y lo que leen la consolidación de memoria, el historial de los turnos siguientes y `replace_stopped`). Las palabras de `continue_after` van citadas como texto de la respuesta anterior, sin las comillas comunes (las de apertura y cierre de Unicode, las rectas y las de otros sistemas de escritura), sin caracteres invisibles de formato, saltos de línea ni el registro de las tools, para que no se lean como un pedido; si la limpieza no deja palabras, el modelo sigue desde donde quedó, sin cita. Es texto que manda el cliente dentro de un bloque que Ynara presenta como propio: la cita baja ese riesgo pero no lo elimina, y se limita a la sesión de la propia persona. `"continue"` sin `continue_after`, `continue_after` sin `"continue"`, o `"continue"` junto con `drop_last_turns > 1` (descartaría la respuesta que dice seguir) → 422. Con `drop_last_turns: 1` sí va («Repetir» un «Seguí»: reemplaza ese intercambio y sigue la respuesta de antes), y con `replace_stopped` también.
  - Qué queda en `conversation_turns`: un turno respondido guarda el turno del usuario y la respuesta, también si el cliente cortó el stream (el turno se commitea entero antes del primer byte SSE) y también el del protocolo de crisis. No guarda nada un turno degradado (`finish_reason="degraded"`), uno con la respuesta vacía ni uno que terminó en error HTTP (4xx, 429, 500). La excepción es una respuesta vacía de un turno cuyas tools dejaron un efecto neto por fila (un alta, un cambio o una baja; una fila creada y borrada en el mismo turno no cuenta, #650) o un `memory.add` exitoso (#655; la escritura la hace la consolidación del turno, que sin turno guardado no se encola): el efecto ya quedó o está por quedar, así que el turno se guarda con su registro y con el acuse «Listo, hecho.» como respuesta (o «Hice lo que pude con esto; abajo está el detalle.» si el turno lo cortó un tope de iteraciones o de tools), el mismo `text` que recibe el cliente (en el stream, como `token`).
  - `session_id`: sin él, el turno abre una sesión nueva. Con él, sigue esa sesión,
    salvo que ya haya terminado: si está cerrada o lleva `SESSION_IDLE_CLOSE_MINUTES`
    (30) sin turnos, el turno abre otra en el `mode` pedido. El cliente siempre adopta
    el `session_id` de la respuesta (o del evento `done`), que puede no ser el que
    mandó. Una sesión ajena o inexistente da **404**
    `{ "detail": { "code": "session_not_found", "message": "sesion no encontrada" } }`
    (el mismo para las dos, sin oráculo de existencia ajena; `CHAT_SESSION_NOT_FOUND_CODE`
    en `packages/shared-schemas/src/chat.ts`). Con el código, el cliente lo distingue de
    otro 404 (un proxy durante un deploy) antes de olvidar la sesión de la conversación
    y mandar el pedido sin ella (#634). Una abierta en otro modo da 409. Con
    `mode: "auto"`, un modo elegido distinto al de la sesión abierta no da 409: abre
    una sesión nueva en ese modo (cada sesión sigue teniendo un solo modo, ADR-035 D5)
    y la vieja la cierra el cierre por inactividad. Con
    `drop_last_turns > 0`, una terminada da 409 `session_ended` en vez de abrir otra, y
    `mode: "auto"` con `session_id` no clasifica: sigue el modo de esa sesión.
    `replace_stopped` hace lo mismo, salvo con `"auto"` y nada que reemplazar (ver arriba).
  - `new_session_id`: el id que el cliente le pone a la sesión de una charla nueva. Sirve para
    reintentar si la red se corta antes del 200: el servidor igual guarda el turno, y con el
    mismo id el reintento sigue esa sesión en vez de abrir otra. Va sin `session_id` (los dos
    juntos → 422). El reintento tiene que llevar también `replace_stopped: true`: sin eso, si el
    primer turno se guardó, agrega otro intercambio igual.
    - Si no existe ninguna con ese id, el turno la crea con él. Si ya existe y es de la
      persona, vale como `session_id` (terminada, abre otra; en otro modo, 409). Si es de otra
      persona, el mismo **404** `session_not_found`: el cliente genera otro id y manda de nuevo.
    - Con `replace_stopped`, reemplaza si la sesión ya está; si no, es un turno normal.
    - Si el primer turno sigue en curso, **429** con `Retry-After`, como cualquier segundo turno
      de la persona. Un mensaje de crisis no espera: abre otra sesión.
    - La sesión real la dicen la respuesta, la cabecera y el `done`: puede no ser ese id.
    - El tope es `CHAT_TEXT_MAX_LENGTH`, con el mismo valor en `app/schemas/chat.py` y en `packages/shared-schemas/src/chat.ts` (ADR-028 D9: no cambia). No sale de un modelo concreto: el presupuesto de contexto es por alias (`context_tokens` de `ynara.config.json[models]`) y el router recorta el historial para que entren el system, el mensaje y la reserva de la respuesta. 4000 caracteres (unos 1.333 tokens con la estimación `len // 3`) entran holgados en el alias más chico (`conversacional`, 32768).
  - Response: `{ text: string, actions: Action[], session_id: UUID, finish_reason: string | null, mode: Mode }`
    - `mode`: el modo que respondió el turno. Con un modo explícito es el pedido (en
      un turno de crisis sobre una sesión abierta en otro modo, el de la sesión); con
      `"auto"`, el elegido. Campo nuevo: un cliente que no lo lee no cambia.
    - `actions` **siempre presente** (lista vacía si no hubo acciones; los modos
      del alias `conversacional` nunca ejecutan tools). El Pydantic es
      `actions = []`, no opcional.
    - `Action = { id, name, arguments, result }` — `result` es el resultado
      ejecutado de la tool (o `{ error: { code, message } }`).
    - **Qué modos pueden traer `actions`**: los del alias `agente` (`productividad`
      y `memoria`). El front lo espeja en `AGENT_MODES`
      (`packages/core/src/features/chat/constants.ts`) con los mismos valores
      (ADR-028 D9); si un modo cambia de alias en `ynara.config.json[modes]`, se
      actualiza ahí en el mismo PR.
    - **Tools de agente REALES (ADR-022)**: en `productividad`, las tools
      `calendar.create_event` / `task.create_task` se ejecutan **síncronas en el turno**
      y ESCRIBEN de verdad (`calendar_events` / `tasks`), atómicas con el commit del
      turno; su `result` trae el recurso creado (`id` presente), NO `not_wired`. El
      modelo puede confirmar la acción en `text` ("listo, te agendé..."). `reminder.*`
      sigue siendo stub `not_wired` (sin backend real). Los modos del alias
      `conversacional` (`tools_enabled=[]`) no exponen ni ejecutan tools.
- **POST** `/v1/chat/stream` (SSE, `text/event-stream`):
  - Mismo request. **Streaming real (#598)**: el turno corre mientras el stream está
    abierto y emite, a medida que pasa, `reasoning` `{ delta }`, `token` `{ delta }`,
    `step` `{ tool, status }` y `discard` `{}` (0..N cada uno, intercalados), y al final `done`
    `{ session_id, actions, finish_reason, mode, memory_refs }` (`mode` como en `/v1/chat`). `error` `{ code, message }` (neutro,
    `code="stream_error"`) cierra el stream si el turno falla después del primer evento.
  - `memory_refs` (B8, «Tenía a mano N recuerdos»): `[{ layer: "semantic"|"episodic"|"procedural", ref: string }]`,
    los recuerdos que entraron al bloque de memoria del turno (después del recorte por
    presupuesto), en el orden del bloque. **Solo referencias**, nunca el texto: el cliente
    lo pide al desplegar con `GET /v1/memory/{layer}/{ref}` (`ref` es el UUID en
    semantic/episodic y la `key` en procedural) y un 404 es «ya no está». Lista vacía sin
    memoria, en un turno degradado o en el protocolo de crisis. Aditivo: no viaja en el
    JSON de `/v1/chat`.
  - `token`: el texto a medida que el modelo lo escribe, en todas las vueltas del tool
    loop. `''.join` de los `token` desde el último `discard` es el texto que se guarda
    como turno del modelo (salvo el parcial de un rechazo del proveedor,
    `content_filter`, que ya se mostró pero no se guarda: el acuse o el fallback salen
    después, separados por `\n\n`).
  - `discard` `{}` (ADR-040): el texto que salió hasta ahí era el que el modelo escribió
    antes de llamar una tool. No es la respuesta y no se guarda: el cliente lo saca de la
    vista. Sale cuando la llamada cierra con tools que se van a ejecutar, antes del primer
    `step`, y solo si se mostró texto. El texto siguiente arranca sin separador. Un
    cliente que no lo conoce lo ignora y sigue mostrando ese texto hasta recargar.
  - `step`: una tool del registry que arranca (`running`) y termina (`done`, `error` si
    devolvió `{ error: … }`, o `no_effect` si no falló pero no cambió nada: un alta frenada,
    un borrado que espera confirmación). Lleva **solo el nombre** (`calendar.create_event`,
    `task.create_task`…), nunca los argumentos ni el resultado (regla 4a). Una tool que
    el modelo inventó no emite `step`. Display-only: los clientes que no lo conocen lo
    ignoran.
  - `reasoning` es el canal de razonamiento separado del modelo, emitido a medida que
    llega (antes del texto de cada vuelta). Solo si el proveedor devolvió razonamiento
    (ADR-028 D9). Es display-only: el front decide si lo muestra, no viaja en `/v1/chat`
    (JSON) y no se guarda en el historial. Que el alias del modo pida no razonar
    (`conversacional`) no garantiza que no llegue: depende del proveedor y del modelo.
  - **Status HTTP antes del stream**: el endpoint espera el primer evento antes de
    responder, así que 401/422/429/404/409 y el 500 de `ModelNotServedError` siguen
    saliendo como status HTTP, sin bytes SSE. El turno de crisis no emite nada en vivo:
    se re-emite entero (`token` troceados + `done`).
  - **Commit antes del `done`**: el turno (sesión, turnos, escrituras de tools y uso)
    commitea entero al final, como en `/v1/chat`, y recién después sale el `done`. Si
    algo falla después del primer evento (el commit, un bug), el stream cierra con
    `error`, sin `done`, y no se guarda nada del turno.
  - **Corte del cliente**: si el cliente cierra la conexión o cancela a mitad del
    stream, el turno **termina igual y se guarda** (los dos turnos y lo que hicieron las
    tools), como cuando el stream era cosmético. El proveedor termina su respuesta y se
    cobra.
  - **Sesión en la cabecera (#634)**: el 200 lleva `X-Chat-Session-Id` con el id de la
    sesión donde queda el turno, el mismo `session_id` que traerá el `done` (expuesto por
    CORS). Con `mode: "auto"` o sin `session_id`, el cliente no la sabe de antemano; si
    corta antes del `done`, es lo que le dice dónde quedó el turno, para reemplazarlo
    (`replace_stopped`) al mandar la pregunta de nuevo. No viaja en los errores HTTP
    (401/422/429/404/409/500) ni en una crisis que no pudo resolver la sesión. `/v1/chat`
    no la lleva: su JSON ya trae el `session_id` junto con el status.
  - **Respaldo**: cada llamada al modelo va por `ResilientClient.stream`: antes del
    primer chunk reintenta el mismo proveedor y pasa al siguiente como `complete`
    (backoff, el `Retry-After` corto de un 429). Con todos los breakers abiertos no
    llama a nadie y el turno degrada enseguida. Un corte a mitad del stream degrada el
    turno: el fallback sale como un tramo más de `token` y el `done`
    trae `finish_reason="degraded"` (el cliente descarta el texto).
  - **Uso de tokens**: el uso de cada llamada sale del stream. Un proveedor compatible
    con OpenAI sin `stream_usage` en `LLM_PROVIDERS` no lo informa y cada llamada se
    cobra al tope diario como uso desconocido (ver abajo).
  - **Interruptor**: `CHAT_STREAM_LIVE=false` vuelve al stream cosmético de ADR-024
    (corre el turno entero con `complete` y re-trocea el texto, sin `step`). Default
    `true`.
- **`finish_reason="degraded"` = IA no disponible (ADR-027).** Cuando el LLM está
  caído/apagado, `ResilientClient` absorbe el `LlmUnavailableError`/`LlmTimeoutError`
  y **ambos** endpoints devuelven **200** (NO 500) con `finish_reason="degraded"` +
  un `text` placeholder enlatado; el turno **no** persiste `conversation_turns` ni
  consolida (la `ChatSession` ancla sí se commitea). El **cliente DEBE** tratar
  `finish_reason="degraded"` como señal de "IA no disponible" y renderizar un estado
  honesto (descartando el `text` placeholder), **no** mostrarlo como una respuesta
  real. El turno degrada igual, **sin** llamar al modelo, si falla el proveedor de
  embeddings al recuperar la memoria (429, timeout, 5xx, credencial o dimensión
  inesperada) en los modos que leen la semántica o la episódica (hoy, los
  cinco): no sigue con el bloque de memoria vacío, porque el modelo contestaría como
  si no hubiera nada guardado. Con `LLM_BACKEND=fake` sin respuestas encoladas el
  servidor también responde `finish_reason="degraded"`; el 500 real queda reservado a
  `ModelNotServedError` (misconfig de deploy), caso distinto de "LLM caído".
- **Protocolo de crisis (compuerta 2 de ADR-028, ADR-030 D7).** Antes del modelo y en
  los cinco modos, `app/llm/crisis/` busca señales de suicidio, autolesión, violencia
  o emergencia en el mensaje. Si hay señal, los dos endpoints responden 200 con el
  texto fijo del protocolo (las líneas viven en `app/llm/crisis/resources.py`) y nada más: no
  se llama al modelo ni a los embeddings, no hay `actions` y `finish_reason` es
  `"stop"`. Los dos turnos se persisten (contexto del turno siguiente), sin
  `consolidate_turn`; si la base falla al guardar, la respuesta sale igual (con una
  conversación nueva, ese `session_id` no quedó guardado y el turno siguiente da 404). Al cerrar
  la sesión, el resumen episódico queda marcado como sensible, igual que en Bienestar
  (ADR-030 D6). La etiqueta de crisis no viaja en el contrato ni queda en logs. El
  prompt compartido de los cinco modos lleva las mismas líneas para lo que los
  patrones no ven.
- **Memoria en pausa (B9).** Con `preferences.memory_paused: true` (`PATCH /v1/users/me`)
  no se guarda nada nuevo de las charlas: el turno se responde y se guarda igual (es el
  historial de la charla), pero **no** se encola `consolidate_turn`, las tools
  `memory.add` / `memory.update` responden `{ error: { code: "memory_paused" } }` sin
  escribir, y al cerrar la sesión (a mano o por inactividad) **no** se encola
  `consolidate_session`; la tarea, si ya estaba en cola, vuelve a mirar la pausa y no hace
  nada. Si la pausa no se puede leer, no se consolida. Leer la memoria (el bloque del turno
  y `memory.search`) y olvidar (`memory.delete`) siguen andando. Borde conocido: si la
  persona pausa, charla, reactiva y recién después se cierra la sesión, esa charla sí se
  resume. El onboarding tampoco guarda nada en pausa (`facts_skipped: "paused"`).
  El corte vive en `app/api/v1/chat.py`, `app/api/v1/sessions.py`,
  `app/workflows/session_idle_close.py`, `app/workflows/consolidation.py` y las tools, no
  en `app/memory/`.
- Permisos: usuario autenticado.
- Rate limit: por `user_id` (del JWT), `CHAT_MAX_REQUESTS` (60) por `CHAT_WINDOW_SECONDS` (60s); 429 con `Retry-After` al cruzar el techo. fail-open si Redis cae. Aplica a `/chat` y `/chat/stream`.
- **Tope diario**: por `user_id`, en plata: `CHAT_DAILY_COST_LIMIT_USD` (2) USD estimados
  por día con los precios de `app/llm/pricing.py` (entrada, salida, caché leída y escrita
  a su precio), de todas las llamadas de sus turnos (los degradados incluidos), el
  clasificador, la consolidación de memoria y la pasada del agente. El uso de un modelo
  sin precio cuenta en tokens contra `CHAT_DAILY_TOKEN_LIMIT` (200000); alcanza
  cualquiera de los dos. Con `CHAT_DAILY_COST_LIMIT_USD` vacío, el tope es solo de tokens,
  de todos los modelos. El día se corta en `America/Argentina/Buenos_Aires`. Se chequea en
  `/chat` y `/chat/stream` después del rate limit y del detector de crisis, y **antes** de
  resolver la sesión y de llamar al modelo. Con señal de crisis **no** se consulta: el
  turno de crisis no llama al modelo, y una persona en crisis que llegó al tope (o con la
  base caída) recibe igual el protocolo. Sin señal, al llegar responde **429** con
  `{ "error": "daily_limit_reached", "detail": "<texto en español>" }` (la forma
  `ApiErrorBody` que lee el front, no el `{ detail }` del rate limit) y `Retry-After`
  con los segundos hasta la medianoche. En el stream es un 429 HTTP, no un evento
  `error`. Lee Postgres (`llm_usage_daily`), no Redis: **no** es fail-open. Cada llamada
  que respondió sin informar el uso se cobra el contexto más grande de los alias de
  `ynara.config.json` (hoy 65536, `unknown_call_tokens()`; en plata, a precio de entrada
  sin caché), para que un proveedor sin
  `usage` no deje el tope abierto. Antes de leer el uso toma un lock consultivo de
  transacción por usuario (`pg_try_advisory_xact_lock`, con reintentos) que dura hasta
  el commit del turno: los turnos del mismo usuario corren en serie y cada uno ve el uso
  del anterior. Si otro turno del mismo usuario no termina en 5 s, responde el 429 del
  rate limit (`{ detail }`, `Retry-After: 5`) en vez de esperar con una conexión
  tomada. El último turno antes del tope puede superarlo en lo que gaste ese turno. El uso se suma al final del turno en un savepoint
  propio: si esa escritura falla, el turno responde igual (con un log que lleva solo el
  tipo de la excepción) y ese uso se pierde. La consolidación y la pasada del agente suman
  desde el worker, en una transacción corta aparte: no le bloquean la fila al turno. No cuentan los embeddings ni el playground.
- Modos: todos.

## /v1/memory

Superficie **privacy-first** donde el **dueño** ve, exporta y borra su propia
memoria con su JWT. **Ola 1** (los 3 GET: list/detail/export) + **Ola 2**
(PATCH/DELETE individual) + **Ola 3** (wipe total con dry-run + confirm). Contrato
+ decisiones en el docstring de [`../app/api/v1/memory.py`](../app/api/v1/memory.py).

Invariantes (regla #3 / ADR-007 / ADR-010):

- **Aislamiento**: todo query filtra por el `user_id` del JWT (ligado en el
  `__init__` del store). Una ref de otro usuario da el **mismo** 404 que una
  inexistente (sin oráculo de existencia ajena).
- **Decrypt post-ownership**: `get_by_id` (semantic/episodic) filtra por
  `id` + `user_id` y retorna `None` **antes** de tocar crypto si la fila no es del
  user; nunca se intenta descifrar el blob de otro usuario.
- El **blob cifrado crudo nunca viaja**: los `*Out` exponen `content` / `summary`
  en **plaintext** (descifrados en el store).

- **GET** `/v1/memory` — lista la memoria del usuario, opcionalmente por capa.
  - Query: `layer?: {semantic, episodic, procedural}`, `limit?: int (1..100, default 50)`,
    `offset?: int (>=0, default 0)`.
  - Response 200 **sin** `layer`: agrupado por capa —
    `{ "semantic": { "items": SemanticMemoryOut[], "total": N }, "episodic": {...}, "procedural": {...} }`.
    `total` es el conteo completo del user en esa capa; `items` es la página
    `limit`/`offset`. Orden: hechos y momentos por `created_at` **DESC** y, si
    empatan, por `id` ASC; preferencias por `key` (única por user).
  - Response 200 **con** `?layer=<capa>`: solo la `*Page` de esa rama
    (`{ "items": [...], "total": N }`).
  - Response 422: `limit` fuera de `[1, 100]`, `offset < 0`, o `layer` inválida.
  - `content` / `summary` van descifrados; el embedding no se expone.
- **GET** `/v1/memory/search?q=` — búsqueda semántica en hechos + momentos.
  - Query: `q: string (1..200)` (requerida). Vacía tras `strip` → 200 con `total: 0`.
  - Response 200: `{ "query": string, "total": N, "results": MemorySearchHit[] }` donde
    `MemorySearchHit = { layer, ref, snippet, score (0..1), occurred_at }`. Orden:
    `semantic` (hechos) primero, luego `episodic` (momentos); `score` es un **proxy por
    rank** decreciente (el store no expone el score crudo del reranker y su firma
    sagrada no se toca, regla #3). `procedural` **no** entra (key-value, sin búsqueda
    semántica).
  - Response 422: `q` ausente o fuera de `1..200`.
  - Response 503: falló el proveedor de embeddings al embeddear la query (cualquier
    `LlmError`: 429, timeout, 5xx, credencial o dimensión inesperada), con
    `detail: "servicio no disponible, intente mas tarde"`, que no repite la query ni
    el texto del proveedor. Si el proveedor respondió 429 con `Retry-After`, el 503
    trae ese header en segundos enteros (redondeado para arriba); si no, va sin él.
  - Permisos: **usuario autenticado** (su propia memoria; los stores filtran por
    `user_id`). El `snippet` va descifrado (regla #4); el blob cifrado nunca viaja. Sin
    migración; **no** toca `app/memory/` (solo llama a `search`, read).
- **GET** `/v1/memory/{layer}/{ref}` — detalle de **un** ítem por capa + referencia.
  - Path: `layer: {semantic, episodic, procedural}`; `ref: UUID` para
    semantic/episodic, `key (str)` para procedural.
  - Response 200: el `*Out` de la capa (`SemanticMemoryOut` / `EpisodicMemoryOut` /
    `ProceduralMemoryOut`) con el contenido descifrado + metadata.
  - Response 404: ref inexistente **o** de otro usuario — **mismo** 404 (status +
    `detail: "memoria no encontrada"`), sin oráculo de existencia ajena.
  - Response 422: `layer` inválida, o `ref` no-UUID en semantic/episodic.
- **GET** `/v1/memory/export` — export JSON versionado de las 3 capas completas.
  - Request: ninguno.
  - Response 200: `{ "version": 1, "exported_at": <iso>, "semantic": SemanticMemoryOut[],
    "episodic": EpisodicMemoryOut[], "procedural": ProceduralMemoryOut[] }` (las 3
    capas **completas**, sin paginar, descifradas), en el mismo orden que
    `GET /v1/memory`. Headers
    `Content-Disposition: attachment; filename="ynara-memory-export.json"` y
    `Cache-Control: no-store` (el cuerpo va descifrado: ningún cache lo guarda).
- **PATCH** `/v1/memory/{layer}/{ref}` — edita **un** ítem de memoria del usuario.
  - Path: `layer: {semantic, episodic, procedural}`; `ref: UUID` para
    semantic/episodic, `key (str)` para procedural.
  - Body (`MemoryPatchRequest`, polimórfico por capa, **no sagrado**): `content?:
    str (1..4096)` para semantic, `value?: object (JSONB)` para procedural. El
    endpoint valida la correspondencia body↔capa.
  - `semantic`: actualiza el `content` (re-embeddea + re-cifra) → 200
    `SemanticMemoryOut`.
  - `procedural`: reemplaza el `value` de una **key existente** (UPDATE puro, **no**
    upsert; **no** resetea el decay — editar a mano no es reforzar, ADR-007 D1) →
    200 `ProceduralMemoryOut`. Si la key no existe → 404 (jamás crea vía PATCH).
  - `episodic`: **405** Method Not Allowed — el `summary` lo genera el worker de
    consolidación; se **borra** (DELETE) o se regenera, no se reescribe a mano.
  - Response 404: ref inexistente **o** de otro usuario — **mismo** 404
    (`detail: "memoria no encontrada"`), sin oráculo ni mutar/descifrar data ajena.
  - Response 422: `layer` inválida, `ref` no-UUID (semantic/episodic), body que no
    aplica a la capa (semantic sin `content`, procedural sin `value`), o `content`
    vacío / >4096.
  - Response 503 (`semantic`): si falla el proveedor de embeddings al re-embeddear el
    contenido nuevo (`detail` neutro; reenvía `Retry-After` en segundos enteros si el
    proveedor respondió 429 con ese header).
  - **Audit (issue #161)**: tras un UPDATE efectivo (semantic/procedural), antes del
    commit, escribe una fila en `audit_log` (`operation=UPDATE`, `target_layer`,
    `target_id`, `record_hash` = SHA-256 del nuevo `content`/`value` canónico;
    `sensitive=false`, `origin_*=None`) en la **misma** transacción que el update.
- **DELETE** `/v1/memory/{layer}/{ref}` — borra **un** ítem de memoria del usuario.
  - Path: igual que PATCH (`layer` + `ref` UUID|key). Aplica a las **3** capas
    (incluida episodic: el dueño sí puede borrar un episodio, aunque no editarlo).
  - Response **204** No Content (sin body) en éxito; el blob cifrado nunca viaja.
  - **Audit (issue #161)**: tras un DELETE efectivo, antes del commit, escribe una fila
    en `audit_log` (`operation=DELETE`, `target_layer`, `target_id`, `record_hash` =
    SHA-256 de la ref/key; `sensitive=true` **solo** para episodic, `origin_*=None`) en
    la **misma** transacción que el borrado.
  - Response 404: ref inexistente **o** de otro usuario — **mismo** 404
    (`detail: "memoria no encontrada"`), sin oráculo ni tocar data ajena.
  - Response 422: `ref` no-UUID en semantic/episodic.
- **POST** `/v1/memory/wipe?dry_run=true` — **dry-run** (preview) del wipe total:
  conteos por capa de lo que se borraría. **Read-only** (no muta, no commitea, no
  descifra). El body se ignora.
  - El preview va en **POST** (no GET) **a propósito**: `/memory/wipe` es la
    superficie de una operación **destructiva**, y un GET debe ser seguro/idempotente
    — un prefetch / crawler que dispare un GET no debe tocarla ni para previsualizar.
    El preview es read-only igual, pero se mueve al verbo no-seguro para que **nunca**
    lo gatille una navegación accidental. El shape es idéntico al del viejo GET.
  - Request: `?dry_run=true` (query); body ninguno.
  - Response 200: `MemoryWipePreview = { "semantic": N, "episodic": N,
    "procedural": N, "total": N }` (`total` = suma de las 3 capas). **Solo
    enteros** (regla #4): nunca `content` / `summary`.
  - **Siempre 200**, incluso todo en 0 (un user sin memoria es estado válido;
    **jamás 404**). El cliente usa estos conteos como los `expected_*` del execute.
- **POST** `/v1/memory/wipe` (sin `dry_run` / `dry_run=false`) — **ejecuta** el wipe
  TOTAL de las 3 capas — **DESTRUCTIVO e irreversible** (hard-delete físico).
  Operación SAGRADA (regla #3).
  - Body (`MemoryWipeConfirm`, **no sagrado**, **obligatorio** en el execute):
    `{ "expected_semantic": int>=0, "expected_episodic": int>=0,
    "expected_procedural": int>=0 }` — los conteos per-capa que el cliente vio en el
    preview fresco (guarda de intención). **Sin body y sin `dry_run` → 422** (el
    execute exige el confirm; para solo previsualizar usá `?dry_run=true`).
  - El endpoint **reconcuenta** las 3 capas y compara con los `expected_*`:
    - **Coinciden** → `wipe()` de las 3 capas + `commit` (recount+wipe+commit en la
      **misma** transacción) → Response 200 `MemoryWipeResult = { "semantic": N,
      "episodic": N, "procedural": N, "total": N }` con los **rowcounts REALES**
      borrados (pueden diferir del preview si el worker insertó en el ínterin; ese
      número siempre es verdad). **Solo enteros** (regla #4). **Audit (issue #161)**:
      por cada capa con rowcount > 0 escribe una fila en `audit_log`
      (`operation=DELETE`, `target_id=None`, `record_hash` = SHA-256 de `wipe:<capa>`;
      episodic `sensitive=true` conservador, semantic/procedural `sensitive=false`), en
      la misma transacción que el wipe.
      También borra los turnos crudos sin consolidar del usuario
      (`conversation_turns`), en la misma transacción. Si no, el cierre de una sesión
      abierta resumiría lo dicho antes del borrado en un episodio nuevo. No cuentan en
      el receipt ni en el audit: no son una capa de memoria.
    - **No coinciden** → Response **409** Conflict con los **conteos ACTUALES** en el
      `detail` (para re-confirmar con un preview fresco); **nada** se borra ni
      commitea. `detail = { "message": str, "semantic": N, "episodic": N,
      "procedural": N, "total": N }` (solo enteros + el message).
  - **Idempotente**: wipe de user vacío con confirm `{0,0,0}` → 200 `{0,0,0,0}`; un
    segundo wipe seguido (preview `{0,0,0}`, confirm `{0,0,0}`) → 200 `{0,0,0,0}`.
    **Jamás 404**. Un confirm viejo `{N,..}` tras ya haber wipeado → **409**
    (anti-doble-click).
  - Response 422: body ausente (sin `dry_run`), o mal formado (campo faltante,
    negativo, o uno de más — `extra=forbid`).
  - **TOCTOU / atomicidad**: el recount y el wipe van en la **misma** transacción
    del request; el confirm es una guarda de INTENCIÓN (prueba que el humano vio el
    plan), no cirugía exacta. El `DELETE WHERE user_id` barre el estado presente
    completo; el receipt reporta el rowcount real. No descifra ni logea contenido.
- Response 401 (todos): sin token / token inválido (`get_current_user`).
- Permisos: **usuario autenticado**, solo su propia memoria.
- Rate limit: dos endpoints están limitados, ambos por `user_id`, con 429 +
  `Retry-After` al cruzar el techo y **fail-open** si Redis cae:
  - `GET /v1/memory/export` (el endpoint más caro): `MEMORY_EXPORT_MAX_REQUESTS` (5)
    por `MEMORY_EXPORT_WINDOW_SECONDS` (3600s). La cuota es **compartida** con
    `GET /v1/users/me/export` (export completo de la cuenta): un export de cualquiera de
    los dos descuenta del mismo bucket.
  - `POST /v1/memory/wipe` **execute** (la operación destructiva): `MEMORY_WIPE_MAX_REQUESTS`
    (5) por `MEMORY_WIPE_WINDOW_SECONDS` (3600s), vía `check_memory_wipe_rate_limit`
    (`memory.py`). Solo gatea el **execute**: el preview `?dry_run=true` es read-only y
    **NO** consume cuota. El check corre **antes** de tocar la DB.
  - El resto de `/v1/memory` (list/detail, PATCH/DELETE individual) no tiene rate-limit
    aplicativo.

## /v1/sessions

Read surfaces + ciclo de vida de la `ChatSession`. Contrato + decisiones en el
docstring de [`../app/api/v1/sessions.py`](../app/api/v1/sessions.py).

Invariante transversal — **aislamiento por `user_id` del JWT**: el listado trae
solo las sesiones del user, y un detail de sesión ajena da el **mismo** 404 que
una inexistente (sin oráculo de existencia ajena). Todas las read surfaces son
**solo lectura** (ningún GET muta ni encola nada).

- **GET** `/v1/sessions` — lista paginada de las sesiones del usuario.
  - Query: `limit?: int (1..100, default 50)`, `offset?: int (>=0, default 0)`.
  - Response 200: `SessionListPage = { "items": SessionOut[], "total": N }`.
    `items` es la página `limit`/`offset` ordenada por `started_at` **DESC** (la
    más reciente primero; si empatan, por `id` ASC); `total` es el conteo **completo** de sesiones del user
    (no el largo de la página), para paginar. `SessionListPage` vive en
    `app/schemas/session_api.py` (no sagrado, espeja `memory_api.py`).
  - Response 422: `limit` fuera de `[1, 100]` o `offset < 0`.
  - **Aislamiento**: `WHERE user_id == current` en el SELECT y en el COUNT — solo
    las sesiones del user; nunca aparecen sesiones ajenas.
- **GET** `/v1/sessions/{session_id}` — detalle de **una** sesión del usuario.
  - Path param: `session_id: UUID`.
  - Response 200: `SessionOut` (mirror del modelo; nunca nada sensible).
  - Response 404: sesión inexistente **o** de otro usuario — **mismo** 404 (status +
    `detail: "sesion no encontrada"`), **sin oráculo** de existencia ajena (idéntico
    al `close`).
- **POST** `/v1/sessions/{session_id}/close` — cierra una sesión seteando `ended_at`.
  - Path param: `session_id: UUID` (la sesión a cerrar).
  - Request: ninguno (el `user_id` sale del JWT, no del body).
  - Response 200: `SessionOut = { id, user_id, mode, started_at, ended_at, created_at, updated_at }`
    (mirror del modelo; `ended_at` queda **no nulo** tras el cierre). Nunca expone
    nada sensible.
  - **Idempotente**: cerrar una sesión ya cerrada devuelve **200** con el `ended_at`
    **original** (no se re-setea; cerrar dos veces es inocuo, **no** 409).
  - Response 404: sesión inexistente **o** de otro usuario — **mismo** 404 (status +
    `detail: "sesion no encontrada"`), **sin oráculo** de existencia ajena
    (aislamiento por `user_id` del JWT, igual que `resolve_chat_session`).
  - Solo setea `ended_at`: **no** toca memoria. En el **primer cierre real**
    (la sesión todavía no estaba cerrada), tras el commit encola
    `consolidate_session.delay()` (consolidación episódica) best-effort
    fail-open: si el broker está caído el close devuelve 200 igual. Un segundo
    cierre (idempotente) **no** re-encola. El cierre es un `UPDATE ... WHERE ended_at IS
    NULL`: si el beat la cerró entre la lectura y la escritura, devuelve el `ended_at` del
    beat y no encola de nuevo. Con la memoria en pausa (`preferences.memory_paused`), o si
    la pausa no se puede leer, **no** encola (B9); el beat de inactividad hace lo mismo.
  - Ningún cliente lo llama hoy: las sesiones se cierran solas por inactividad. El
    beat `close_idle_sessions` corre cada 5 minutos, cierra las que llevan
    `SESSION_IDLE_CLOSE_MINUTES` más un margen de 15 minutos sin turnos (como mucho
    100 por corrida), pone `ended_at` en su última actividad y encola la misma
    consolidación episódica. No la encola si la sesión no tiene turnos (no hay nada que
    resumir) ni si terminó hace más de 7 días: el episodio se fecharía hoy y volvería
    como reciente con una ventana de retención entera.
- Response 401 (todas las rutas): sin token / token inválido (`get_current_user`).
- Response 429 (todas las rutas): supera el rate-limit por `user_id` —
  `detail: "demasiados intentos, intente mas tarde"` (neutro) + header
  `Retry-After` == `SESSIONS_WINDOW_SECONDS`.
- Permisos: **usuario autenticado** (solo sobre sus propias sesiones).
- Rate limit: por `user_id` (del JWT), **un solo bucket** compartido por las 3 rutas
  (`list`/`get`/`close`), `SESSIONS_MAX_REQUESTS` (120) por `SESSIONS_WINDOW_SECONDS`
  (60s); 429 con `Retry-After` al cruzar el techo. fail-open si Redis cae (sin freno,
  baseline). El check corre **antes** de tocar la DB.
- Modos: todos.

## /v1/events

CRUD del dominio **Agenda** (ADR-023). El front (web + mobile) ya consume estos
endpoints (`packages/core/src/features/agenda/api.ts`); el contrato del wire vive
en `packages/shared-schemas/src/agenda.ts` y lo espejan los schemas
`app/schemas/calendar_event.py` ("Pydantic gana, Zod sigue"). Contrato + decisiones
en el docstring de [`../app/api/v1/events.py`](../app/api/v1/events.py).

Invariantes transversales:

- **Aislamiento por `user_id` del JWT**: el listado trae solo los eventos del user;
  pedir, editar o borrar un evento inexistente **o** de otro usuario da el **mismo**
  404 (sin oráculo de existencia ajena).
- **Invariante ADR-023** (`recurrenceNeedsTimeZone`): un evento con `recurrence` no
  vacía DEBE traer `time_zone` → 422 si no. Se enforcea en el `POST` (schema) y en el
  `PATCH` sobre el **estado mergeado** (la fila guardada + el patch). No se expande
  recurrencia server-side (fase posterior): se guarda como array de texto y se
  devuelve tal cual.
- `CalendarEventOut` **no** expone `user_id` / `created_at` / `updated_at` (el contrato
  del front no los declara); el fin del bloque es derivado (`start_at + duration_min`).

- **GET** `/v1/events` — lista los eventos del usuario, ordenados por `start_at` **ASC** y,
  si empatan, por `id` ASC (orden total: paginar con `offset` no saltea ni repite).
  - Query: `limit?: int (1..200, default 100)`, `offset?: int (>=0, default 0)`,
    `from?` y `to?` (ISO 8601 **con huso**; el `+` del offset va escapado como `%2B`). El
    `user_id` sale del JWT.
  - Rango (`from` + `to`, Agenda por semanas): trae lo que se **cruza** con `[from, to)`
    (arranca antes de `to` y termina, `start_at + duration_min`, después de `from`: lo
    que arranca en la semana y también lo que arrancó antes y sigue en curso) **más** toda
    serie con `recurrence` no vacía que arranca antes de `to` (la expansión sigue en el
    cliente, ADR-023). Sin rango, el listado completo de siempre.
  - Límites del rango: trae también las series que **ya terminaron** (un `UNTIL` o un
    `COUNT` vencidos no se miran en el servidor: el cliente expande y descarta); un
    evento que termina justo en `from` no entra. El servidor no conoce el huso de la
    pantalla: el cliente arma `from`/`to` en el huso de la persona (la medianoche local
    del lunes, no la de UTC).
  - Response 200: `EventsResponse = { "items": CalendarEventOut[], "total": N }` donde
    `CalendarEventOut = { id, title, start_at, duration_min, mode, status, location, time_zone, all_day, recurrence, source, notes, meeting_url }`, con `source: "ynara" | "google"` siempre presente (ADR-041: `google` = importado de Google Calendar, de solo lectura). `notes` y `meeting_url` son `string|null`,
    y siempre `null` en un evento de Google: la importación no los trae.
    `total` es el conteo **completo**: de todos los eventos del user sin rango, o de todo
    el rango (no de la página) con `from`/`to`. `EventsResponse` vive en
    `app/schemas/calendar_event_api.py` (no sagrado, espeja `EventsResponseSchema` del front).
  - Response 422: `limit` fuera de `[1, 200]` o `offset < 0`; `from` sin `to` (o al
    revés), alguno sin huso, que no sea una fecha, o `from >= to` (`detail` neutro, sin
    los valores).
- **GET** `/v1/events/{event_id}` — un evento del usuario por id (el de un enlace o un aviso;
  con la agenda paginada, puede no venir en el listado).
  - Response 200: `CalendarEventOut`, también si es de Google (`source = "google"`).
  - Response 404: inexistente **o** de otro usuario — **mismo** 404 (`detail: "evento no encontrado"`). Un `event_id` que no es UUID da 422.
- **POST** `/v1/events` — crea un evento del usuario.
  - Request: `EventCreate = { title: string (min 1), start_at: datetime (ISO+offset), duration_min: int (>0), mode?: Mode|null, location?: string|null, time_zone?: string|null, all_day?: bool (default false), recurrence?: string[]|null, notes?: string|null (máx. 4000), meeting_url?: string|null (enlace `http`/`https`, sin usuario ni contraseña, máx. 2048) }`. `recurrence` admite hasta 400 líneas de 500 caracteres, y 25.000 entre todas; la regla no se valida (una que Ynara no sabe evaluar cuenta su primera fecha). `status` **no** se acepta del body (`extra: forbid`): arranca `confirmed` server-side.
  - Response **201**: `CalendarEventOut` del evento creado (`status: "confirmed"`).
  - Response 422: validación (title vacío, `duration_min` ≤ 0, `start_at` no-ISO, `meeting_url` que no es un enlace `http`/`https`: `meeting_url_invalid`, `recurrence` fuera de los topes, un texto con el carácter nulo: `text_nul`) o invariante ADR-023 (`recurrence` sin `time_zone`).
- **PATCH** `/v1/events/{event_id}` — update **parcial** de un evento del usuario.
  - Path param: `event_id: UUID`.
  - Body: `EventPatch` — todos los campos opcionales (`title`, `start_at`, `duration_min`, `mode`, `status`, `location`, `time_zone`, `all_day`, `recurrence`, `notes`, `meeting_url`; `null` limpia las notas o el enlace). Solo se aplican los campos **enviados** (`exclude_unset`); los demás quedan intactos. A diferencia del create, el patch **sí** acepta `status`.
  - Response 200: `CalendarEventOut` del evento actualizado.
  - Response 404: evento inexistente **o** de otro usuario — **mismo** 404 (status + `detail: "evento no encontrado"`), sin oráculo de existencia ajena.
  - Response **409** `{ "detail": { "code": "event_read_only", "message": … } }`: el evento viene de Google Calendar (`source = "google"`), de solo lectura en Ynara (ADR-041 D4); no se toca nada.
  - Response 422: invariante ADR-023 sobre el **estado mergeado** (si tras el patch el evento queda con `recurrence` no vacía y sin `time_zone`) — y **no** se commitea; o validación de campos (las mismas del `POST`).
  - **Borrar una sola fecha de una serie** es este mismo `PATCH`: `recurrence` con las líneas
    que ya tenía más `EXDATE;TZID=<time_zone>:<YYYYMMDDTHHMMSS>`, la hora local de esa fecha
    (`T000000` si es de día completo). El evento, su `start_at` y su regla no cambian.
- **POST** `/v1/events/{event_id}/occurrences/move` — mueve **una sola fecha** de una serie: la
  serie la saltea y queda un evento suelto en la hora nueva. Las dos cosas en una transacción.
  - Request: `OccurrenceMove = { occurrence_start: datetime, start_at: datetime, duration_min?: int|null (>0) }`,
    las dos fechas ISO 8601 **con huso**. `occurrence_start` es el inicio de esa fecha como se ve
    en la agenda (se compara al segundo; si es de día completo, por día en el huso del evento).
    Sin `duration_min` queda la de la serie.
  - Response 200: `{ "series": CalendarEventOut, "event": CalendarEventOut }`. `series` suma una
    línea `EXDATE` (`EXDATE:<UTC>Z`, o `EXDATE;VALUE=DATE:<día>` si es de día completo). `event`
    copia `title`, `mode`, `status`, `location`, `notes`, `meeting_url`, `time_zone` y `all_day`;
    no se repite.
  - Response 404: evento inexistente **o** de otro usuario — **mismo** 404.
  - Response **409** `{ "detail": { "code": "occurrence_not_found", "message": … } }`: la fecha no
    es de la serie, ya está salteada, el evento no se repite o Ynara no sabe evaluar su regla.
    Dos pedidos a la vez por la misma fecha: uno da 200 y el otro, este 409.
  - Response **409** `event_read_only`: es de Google Calendar (igual que el `PATCH`).
  - Response 422: una fecha sin huso, `duration_min` ≤ 0, un campo de más, o la serie ya está en
    los topes de `recurrence` (`detail: "recurrence es demasiado larga."`). No se guarda nada.
- **DELETE** `/v1/events/{event_id}` — borra un evento del usuario.
  - Path param: `event_id: UUID`.
  - Response **204** No Content (sin body).
  - Response 404: evento inexistente **o** de otro usuario — **mismo** 404 (`detail: "evento no encontrado"`), sin oráculo ni tocar data ajena.
  - Response **409** `event_read_only`: el evento es importado de Google Calendar (igual que el `PATCH`).
- Response 401 (todas las rutas): sin token / token inválido (`get_current_user`).
- Response 429 (todas las rutas): supera el rate-limit por `user_id` —
  `detail: "demasiados intentos, intente mas tarde"` (neutro) + header
  `Retry-After` == `EVENTS_WINDOW_SECONDS`.
- Permisos: **usuario autenticado** (solo sobre sus propios eventos).
- Rate limit: por `user_id` (del JWT), **un solo bucket** compartido por las 6 rutas
  (`list`/`get`/`create`/`patch`/`move`/`delete`), `EVENTS_MAX_REQUESTS` (120) por
  `EVENTS_WINDOW_SECONDS` (60s); 429 con `Retry-After` al cruzar el techo. fail-open si
  Redis cae. El check corre **antes** de tocar la DB.
- Modos: todos.

## /v1/integrations/google-calendar

Google Calendar **de solo lectura** (ADR-041): la persona conecta su calendario principal y
sus eventos aparecen en Hoy, Agenda, la búsqueda y el chat con `source: "google"`. Ynara no
escribe nada en Google. Lógica en [`../app/services/google_calendar.py`](../app/services/google_calendar.py),
cliente HTTP en [`../app/integrations/google_calendar.py`](../app/integrations/google_calendar.py)
y router en [`../app/api/v1/google_calendar.py`](../app/api/v1/google_calendar.py). Mirror Zod
en `packages/shared-schemas/src/integrations.ts`.

- Disponible solo con `GOOGLE_CLIENT_ID` **y** `GOOGLE_CLIENT_SECRET` (secreto, solo en el
  backend). Sin ellos: `GET` responde `available: false` y `POST` / `POST …/sync` dan **404**
  (`detail: { code: "google_calendar_unavailable", message }`); `DELETE` igual limpia lo local.
- Todas las rutas son autenticadas (JWT) y operan sobre el `user_id` del token. Los errores
  llevan `{ "detail": { "code", "message" } }`; el `message` nunca trae texto de Google, el
  código recibido ni tokens.
- Estado (`GoogleCalendarStatusOut`): `{ available: bool, connected: bool, status: "connected" | "revoked" | "error" | null, last_synced_at: datetime | null, imported_count: int }`.
  `connected` es `false` sin conexión y con `status = "revoked"` (hay que reconectar); con
  `error` sigue `true`. `last_synced_at` es `null` hasta la primera sincronización completa.

- **GET** `/v1/integrations/google-calendar` — el estado. Siempre 200; no le habla a Google.
- **POST** `/v1/integrations/google-calendar` — conecta.
  - Request: `{ "code": string (1..2048) }`, el código de un solo uso del cliente de código de Google Identity Services (`initCodeClient`, único permiso `calendar.events.readonly`). El backend lo canjea en `https://oauth2.googleapis.com/token` con `redirect_uri=postmessage` y guarda el refresh token **cifrado** (`info` de HKDF propio, no el de la memoria).
  - Response 200: el estado. Sincroniza en el mismo pedido con un tope de **10 s**; si no termina (o falla por algo propio), la conexión queda guardada, la sincronización sigue en Celery y la respuesta trae `last_synced_at: null` e `imported_count` en 0 (los que ya había).
  - Response 400 `invalid_code`: Google rechazó el código. Response 400 `no_refresh_token`: el canje salió bien pero Google no devolvió refresh token (ya había autorizado antes): no se guarda nada, se revoca el access token en Google (best-effort) y el front repite con `prompt=consent`.
  - Response 422 `calendar_scope_missing`: la respuesta no trae `calendar.events.readonly` (lo destildó): no se guarda nada, se revoca lo recibido (best-effort).
  - Response 502 `google_unavailable`: Google no respondió o rechazó el pedido. Response 404: no disponible. Response 429: límite por `user_id` compartido con `DELETE` (`GOOGLE_CALENDAR_LINK_MAX_REQUESTS` = 10 por `GOOGLE_CALENDAR_LINK_WINDOW_SECONDS` = 600 s). Si la conexión ya existía, el refresh token anterior se pisa sin revocarlo: el `/revoke` de Google mata el grant entero de esa cuenta de Google para este cliente y se llevaría puesto el recién recibido.
- **POST** `/v1/integrations/google-calendar/sync` — sincroniza ahora.
  - Response 200: el estado (un error de Google no es un error del pedido: queda en `status` / `last_synced_at`; `invalid_grant` pasa la conexión a `revoked`, los eventos importados se quedan).
  - Response 409 `google_calendar_not_connected`: sin conexión o `revoked`. Response 404: no disponible.
  - Response 429: rate-limit por `user_id` (`GOOGLE_CALENDAR_SYNC_MAX_REQUESTS` = 6 por `GOOGLE_CALENDAR_SYNC_WINDOW_SECONDS` = 600 s), `detail` neutro + `Retry-After`. fail-open si Redis cae.
- **DELETE** `/v1/integrations/google-calendar` — desconecta. Revoca el token en `https://oauth2.googleapis.com/revoke` (si Google no responde, sigue igual), borra la conexión y los eventos importados (`source = google`; los propios no se tocan). Response **204**; idempotente (sin conexión también da 204). Response 429: el mismo límite que `POST`. Toma el lock de la conexión antes de borrar los eventos, así una sincronización en curso no deja eventos huérfanos.
- Qué se importa: solo `calendars/primary`, `singleEvents=true` (cada repetición, un evento suelto), de 7 días atrás a 90 adelante, hasta 2500 eventos; de cada uno `id`, `status`, `summary` (sin título: «Sin título»), inicio, fin y huso (día completo → `all_day`, a las 00:00 del huso de la persona, duración en días × 1440; se ancla en el huso **del calendario de Google**, no en `users.time_zone`, que es `UTC` durante el onboarding, y ese huso es también el `time_zone` del evento si Google no manda uno). Los importados de antes de la ventana se conservan. Sincroniza por upsert `(user_id, external_id)`, borra los cancelados y los importados de la ventana que Google ya no devuelve (si se alcanzó el tope de 2500 no borra los que no vio). Sola: Celery beat cada 30 minutos sobre las conexiones `connected` y `error` (`workflows.sync_google_calendars`, que encola `workflows.sync_google_calendar` por usuario).
- Permisos: **usuario autenticado**. Modos: todos.

## /v1/tasks

CRUD del dominio **TAREAS** (Fase D1, espejo de Agenda/ADR-023). El dashboard "Hoy"
de la web ya consume estos endpoints (`packages/core/src/features/today/api.ts`); el
contrato del wire vive en `packages/shared-schemas/src/today.ts` y lo espejan los
schemas `app/schemas/task.py` ("Pydantic gana, Zod sigue"). Las tareas se crean por
dos caminos: el alias `agente` desde la conversación (`task.create_task`, ver TOOLS.md;
idempotente ante reintentos) y la persona a mano desde Hoy («Sumar un pendiente»,
`POST /v1/tasks`; inserta siempre). Contrato + decisiones en el docstring de
[`../app/api/v1/tasks.py`](../app/api/v1/tasks.py).

Invariantes transversales:

- **Aislamiento por `user_id` del JWT**: el listado trae solo las tareas del user;
  editar, borrar o reordenar una tarea inexistente **o** de otro usuario da el
  **mismo** 404 (sin oráculo de existencia ajena).
- `TaskOut` **no** expone `user_id` / `created_at` / `updated_at` (el contrato del
  front no los declara); el fin del bloque (cuando hay horario) es derivado
  (`scheduled_at + duration_min`). `scheduled_at` / `duration_min` son nullable.
- `mode` (nullable, el tinte por modo de Hoy) y `priority` (`normal` | `alta`, «lo
  importante»; `normal` por default).
- `completed_at`: cuándo se completó. Lo pone el servidor al pasar a `done` y lo limpia al
  volver a `pending`; repetir `done` no lo mueve. `null` en una hecha de antes de que se guardara.
- `position` (nullable): el lugar que le dio la persona al reordenar, desde 0. `null` si nunca
  se movió. Cada reordenamiento se lo pone a **todos** los pendientes.

- **GET** `/v1/tasks` — lista las tareas del usuario, **pending primero**.
  - Orden de las pendientes: el que les dio la persona a mano (`POST /v1/tasks/reorder`),
    después `scheduled_at` **ASC** (las sin horario, al final) y, si empatan, `id` ASC.
  - Orden de las hechas: `completed_at` **DESC** (las que no tienen fecha, al final), así las
    de hoy entran en la primera página.
  - Query: `limit?: int (1..200, default 100)`, `offset?: int (>=0, default 0)`. El
    `user_id` sale del JWT.
  - Response 200: `TasksResponse = { "items": TaskOut[], "total": N }` donde
    `TaskOut = { id, title, status, scheduled_at, duration_min, mode, priority, completed_at, position }`. `total` es el conteo
    **completo** de tareas del user. `TasksResponse` vive en
    `app/schemas/task_api.py` (no sagrado, espeja `TasksResponseSchema` del front).
  - Response 422: `limit` fuera de `[1, 200]` o `offset < 0`.
- **POST** `/v1/tasks` — crea un pendiente del usuario («Sumar un pendiente»).
  - Request: `TaskCreate = { title: string (min 1), scheduled_at?: datetime|null (ISO+offset), duration_min?: int (>0)|null, mode?: Mode|null, priority?: "normal"|"alta" }`. `status` **no** se acepta del body (`extra: forbid`): arranca `pending`; `priority`, si no viene, `normal`.
  - Response **201**: `TaskOut` de la tarea creada (el objeto solo, **sin** la clave `created` de la tool del agente).
  - **Sin dedupe** (`TaskStore.add_task`, como `POST /v1/reminders`): dos altas iguales son dos tareas.
  - Response 422: validación (title vacío, `duration_min` ≤ 0, enum inválido, campo extra).
- **POST** `/v1/tasks/reorder` — guarda el orden a mano de los pendientes.
  - Request: `TaskReorder = { ids: UUID[] }` (1 a 200, sin repetir): los pendientes en el
    orden que tienen que quedar. Puede ser una **parte** de la lista: esos se reparten los
    lugares que ya ocupaban y el resto no se mueve. Una tarea ya hecha se ignora.
  - Response **204** No Content. El orden se lee en `GET /v1/tasks` (y en `position`); un
    pendiente nuevo va después de los ordenados.
  - Response 404: alguna tarea inexistente **o** de otro usuario — el **mismo** 404 (`detail: "tarea no encontrada"`) y no cambia nada.
  - Response 422: `ids` vacío, con repetidos, de más de 200 o que no son UUID.
- **PATCH** `/v1/tasks/{task_id}` — update **parcial** de una tarea del usuario.
  - Path param: `task_id: UUID`.
  - Body: `TaskPatch = { status?: "pending"|"done", title?: string (min 1), scheduled_at?: datetime|null, mode?: Mode|null, priority?: "normal"|"alta" }` (`extra: forbid`, al menos un campo). Solo se aplican los **enviados** (`exclude_unset`): `{ status }` solo sigue siendo el toggle del check (el front manda el estado **opuesto**); `scheduled_at: null` deja la tarea sin horario y `mode: null` la vuelve transversal.
  - Response 200: `TaskOut` de la tarea actualizada (el objeto **solo**, no el envelope `items`/`total`).
  - Response 404: tarea inexistente **o** de otro usuario — **mismo** 404 (status + `detail: "tarea no encontrada"`), sin oráculo de existencia ajena.
  - Response 422: body vacío, `null` en `status`/`title`/`priority`, enum inválido o campo extra.
- **DELETE** `/v1/tasks/{task_id}` — borra una tarea del usuario.
  - Path param: `task_id: UUID`.
  - Response **204** No Content (sin body).
  - Response 404: tarea inexistente **o** de otro usuario — **mismo** 404 (`detail: "tarea no encontrada"`), sin oráculo ni tocar data ajena.
- Response 401 (todas las rutas): sin token / token inválido (`get_current_user`).
- Response 429 (todas las rutas): supera el rate-limit por `user_id` —
  `detail: "demasiados intentos, intente mas tarde"` (neutro) + header
  `Retry-After` == `TASKS_WINDOW_SECONDS`.
- Permisos: **usuario autenticado** (solo sobre sus propias tareas).
- Rate limit: por `user_id` (del JWT), **un solo bucket** compartido por las 5 rutas
  (`list`/`create`/`reorder`/`patch`/`delete`), `TASKS_MAX_REQUESTS` (120) por `TASKS_WINDOW_SECONDS` (60s); 429 con
  `Retry-After` al cruzar el techo. fail-open si Redis cae. El check corre **antes** de
  tocar la DB.
- Modos: todos.

## /v1/reminders

CRUD del dominio **Recordatorios** (por-tiempo). Tabla DEDICADA `reminders` (NO `tasks`).
El alta también la hace el **agente** (`reminder.set`, ver TOOLS.md); este CRUD expone la
superficie completa. El scheduler `dispatch_due_reminders` (Celery beat, cada minuto)
despacha los vencidos. Contrato + decisiones en
[`../app/api/v1/reminders.py`](../app/api/v1/reminders.py).

**Aviso por Web Push** ([ADR-042](../../../docs/architecture/adrs/ADR-042-avisos-por-web-push.md)).
Cuando un recordatorio vence, el despacho le manda el aviso (cifrado de punta a punta) a
las suscripciones web de la persona, si tiene `notify_reminders` prendido (ver
[/v1/push](#v1push)): el texto como título, «Recordatorio · HH:MM» (hora local) como cuerpo
y los botones «Hecho» y «En 10 minutos», que van a `POST /v1/push/actions`. `sent` quiere decir **vencido y despachado**, no «llegó a un
dispositivo»: se marca igual sin suscripciones, con los avisos apagados, si el envío falló
o si venció hace más de 30 minutos. Solo un envío en el que todas las suscripciones dieron
un error pasajero (429, 5xx, red) lo deja en `pending` para el minuto siguiente. La web
consume estas rutas desde Hoy y Agenda; el chat crea y consulta recordatorios en el modo
`productividad` (`reminder.set` / `reminder.list`), y salen en el export de la cuenta.

Invariantes transversales (mismas que `/v1/events`):

- **Aislamiento por `user_id` del JWT**: el listado trae solo los del user; un
  `PATCH`/`postpone`/`DELETE` de uno inexistente **o** de otro usuario da el **mismo** 404 (sin
  oráculo). `ReminderOut` **no** expone `user_id` / `created_at` / `updated_at`.
- **`status` server-set**: arranca `pending` en el `POST` (no se acepta del body); el
  `PATCH` sí acepta `status`: `cancelled`, `done` (la persona lo cerró desde Hoy) y
  `pending` (re-activar, o deshacer un `done`). `sent` es solo del scheduler (422). Ni
  `cancelled` ni `done` se despachan. Deshacer un `done` cuya hora ya pasó lo deja en
  `sent` (no se vuelve a despachar); con la hora a futuro, vuelve a `pending`.
- **Repetición** (ADR-042 D4b): con `recurrence`, la fila es una **serie** y `remind_at` es
  su próxima fecha. Cada día ya avisado o hecho es otra fila, con `series_id` y sin
  `recurrence`; al cerrar otro día se borran los de más de 7 días. `recurrence` acepta una `RRULE` (el prefijo es
  opcional) con `FREQ` `DAILY`/`WEEKLY`/`MONTHLY`/`YEARLY` y `INTERVAL`, `BYDAY`,
  `BYMONTHDAY`, `BYMONTH`, `WKST` o `UNTIL`; `COUNT` y las reglas que no caen nunca dan 422.
  Al cambiar `time_zone` en `PATCH /v1/users/me`, cada serie queda a la misma hora de reloj (si hoy
  esa hora ya pasó en el huso nuevo, la próxima fecha queda como estaba).

- **GET** `/v1/reminders` — lista los recordatorios del usuario, ordenados por `remind_at` **ASC**
  y, si empatan, por `id` ASC.
  - Query: `limit?: int (1..200, default 100)`, `offset?: int (>=0, default 0)`.
  - Response 200: `RemindersResponse = { "items": ReminderOut[], "total": N }` donde
    `ReminderOut = { id, text, remind_at, status, recurrence: string | null, series_id: UUID | null }`. `total` es el conteo completo del user.
    `RemindersResponse` vive en `app/schemas/reminder_api.py` (no sagrado).
  - Response 422: `limit` fuera de `[1, 200]` o `offset < 0`.
- **POST** `/v1/reminders` — crea un recordatorio del usuario.
  - Request: `ReminderCreate = { text: string (min 1), remind_at: datetime (ISO+offset), recurrence?: string | null }`. Con `recurrence`, `remind_at` da la hora y se corre a la primera fecha futura de la regla. `status` **no** se acepta del body (`extra: forbid`): arranca `pending` server-side.
  - Response **201**: `ReminderOut` del recordatorio creado (`status: "pending"`).
  - Response 422: validación (text vacío, `remind_at` no-ISO o sin huso: `timezone_aware`, `recurrence` inválida: `invalid_recurrence`, o sin ninguna fecha futura).
- **PATCH** `/v1/reminders/{reminder_id}` — update **parcial** de un recordatorio del usuario.
  - Path param: `reminder_id: UUID`. Body: `ReminderPatch` — `text?`, `remind_at?` (con huso, como en el alta), `status?: "pending"|"cancelled"|"done"`, `recurrence?: string | null` (`null` deja de repetirlo), `occurrence_at?` (ver abajo; todos opcionales). Solo se aplican los enviados (`exclude_unset`).
  - Sobre una serie, `status: "done"` cierra solo el día que toca (en el mismo body vale `text`; `remind_at` y `recurrence` se ignoran): la respuesta es la fila de ese día (**otro `id`**, el que hay que usar para deshacer) y la serie queda en la próxima fecha. `occurrence_at` (con huso, no se guarda) dice qué día cerrar, el que mostraba la pantalla; 404 si no está. Sin él, si el día de hoy ya está cerrado, responde esa misma fila, y `status: "pending"` solo sobre la serie la reabre. `remind_at` y `recurrence` cambian la serie de ahí en adelante; 422 si la regla no tiene ninguna fecha futura.
  - Mover un recordatorio `sent` a una hora futura, sin mandar `status`, lo vuelve a `pending`: el despacho lo ve de nuevo y avisa a la hora nueva. Uno `done` sigue `done` y no avisa: para reabrirlo hay que mandar también `status: "pending"`.
  - Response 200: `ReminderOut` del recordatorio actualizado.
  - Response 404: inexistente **o** de otro usuario — **mismo** 404 (`detail: "recordatorio no encontrado"`), sin oráculo.
- **POST** `/v1/reminders/{reminder_id}/postpone` — pasa un recordatorio a otra hora. De uno que se repite mueve **solo un día** y la serie sigue a su hora.
  - Path param: `reminder_id: UUID`. Body: `ReminderPostpone = { remind_at: datetime (ISO+offset), occurrence_at: datetime (ISO+offset) }`. `occurrence_at` es la hora que mostraba la pantalla: sobre una serie dice qué día mover, aunque ya haya avanzado (una pantalla vieja o un reintento no tocan la fecha siguiente).
  - Response 200: `ReminderOut` de ese día (sobre una serie, **otro `id`**: el que hay que usar para deshacer). Queda `pending` y avisa a la hora nueva; con una hora que ya pasó queda `sent` y no vuelve a avisar (así se deshace).
  - Response 404: inexistente, de otro usuario, cancelado, ya hecho **o** sin ese día en la serie — **mismo** 404. Response 422: una hora sin huso.
- **DELETE** `/v1/reminders/{reminder_id}` — borra un recordatorio del usuario; si es una serie, también sus días.
  - Response **204** No Content. Response 404: inexistente **o** ajeno — **mismo** 404.
- Response 401 (todas): sin token / token inválido.
- Response 429 (todas): rate-limit por `user_id` — `detail` neutro + `Retry-After` ==
  `REMINDERS_WINDOW_SECONDS`.
- Permisos: **usuario autenticado** (solo sus propios recordatorios).
- Rate limit: por `user_id`, **un bucket** compartido por las 5 rutas,
  `REMINDERS_MAX_REQUESTS` (120) por `REMINDERS_WINDOW_SECONDS` (60s); fail-open si Redis
  cae. El check corre **antes** de tocar la DB.
- Modos: todos.

## /v1/devices

Registro de **device tokens** de push (FCM/APNS/web push) por dispositivo. Contrato +
decisiones en [`../app/api/v1/devices.py`](../app/api/v1/devices.py).

Los tokens de mobile (`ios`/`android`) se guardan pero hoy no reciben nada: los avisos van
solo por Web Push, y la web se suscribe por [/v1/push](#v1push), que guarda la fila `web`
con sus claves.

Decisiones (regla #4): el `token` es una **credencial** — el unregister va por **body**, no
por path (no aparece en URLs/logs de acceso). `DeviceTokenOut` no expone `user_id`. **Sin
rate-limit** por tiempo (precedente `users.py` PATCH: write de bajo costo sobre la propia
fila), pero **sí un cap** de tokens por usuario (`MAX_DEVICE_TOKENS_PER_USER` = 20) que corta
el alta de tokens nuevos con un 429 (anti-inflado de la tabla). Una re-asignación de un token
entre usuarios se registra en logs con **solo** ids (nunca el token).

- **POST** `/v1/devices` — registra (upsert) un device token del usuario.
  - Request: `DeviceRegister = { platform: "ios"|"android"|"web", token: string (1..512) }`. `extra: forbid`. `web` está en el enum pero se rechaza (422, abajo).
  - Response **201** (alta nueva) / **200** (re-registro: upsert por `token`, re-asigna el dueño sin duplicar): `DeviceTokenOut = { id, platform, token, last_seen_at }`.
  - Response 422: `platform` fuera del enum, `token` vacío / > 512, o campo extra. También con `platform: "web"` o con un `token` que ya es una suscripción de Web Push (`detail: "las suscripciones web se registran en /v1/push/subscriptions"`): las suscripciones web entran con sus claves por [/v1/push](#v1push).
  - Response **429**: el usuario alcanzó el cap de device tokens (`MAX_DEVICE_TOKENS_PER_USER` = 20) y registra uno **nuevo**; `detail` genérico (regla #4). Un re-registro de un token ya existente **no** cuenta contra el cap (nunca da 429).
- **DELETE** `/v1/devices` — des-registra un device token del usuario (token por **body**).
  - Request: `DeviceUnregister = { token: string (1..512) }`.
  - Response **204** No Content. Response 404: token inexistente **o** de otro usuario — **mismo** 404 (`detail: "device token no encontrado"`), sin oráculo.
- Response 401 (ambas): sin token / token inválido.
- Permisos: **usuario autenticado** (solo sus propios devices).
- Modos: todos.

## /v1/push

Avisos por **Web Push** ([ADR-042](../../../docs/architecture/adrs/ADR-042-avisos-por-web-push.md)):
la web pide la clave pública VAPID, suscribe el navegador con ella y manda la suscripción
acá. Los despachos de Celery (`app/workflows/`: `dispatch_due_reminders`,
`dispatch_event_alerts`, `dispatch_daily_brief`) le mandan los avisos, cifrados de punta a
punta (RFC 8291). Contrato + decisiones en [`../app/api/v1/push.py`](../app/api/v1/push.py).

Una suscripción es una fila `platform="web"` de `device_tokens` con el endpoint en `token` y
sus claves en `p256dh` y `auth`. El endpoint es una credencial de envío: va siempre por
body, nunca se loguea y el 422 no lo repite. Solo se aceptan endpoints https de los
servicios de push de los navegadores (FCM, Mozilla, Apple, WNS): el servidor les manda
pedidos, y sin esa lista sería un SSRF.

- **GET** `/v1/push/config` — la clave pública VAPID.
  - Response 200: `PushConfigOut = { public_key: string | null }` (base64url sin padding,
    punto P-256 sin comprimir de 65 bytes). `null` si el servidor no tiene `VAPID_*`.
- **POST** `/v1/push/subscriptions` — guarda la suscripción del navegador (upsert por
  endpoint; si era de otra cuenta, se re-asigna).
  - Request: `PushSubscriptionIn` = `PushSubscription.toJSON()`:
    `{ endpoint: string (https, ≤2048), expirationTime?: number | null, keys: { p256dh, auth } }`.
    El tope es 2048 porque un endpoint de WNS (Edge en Windows) puede pasar los 512.
  - Response **204**.
  - Response 422: endpoint fuera de la lista o no https, claves que no son de Web Push
    (`p256dh` de 65 bytes en la curva, `auth` de 16), campo extra.
  - Response **429**: la persona ya tiene `MAX_DEVICE_TOKENS_PER_USER` (20) dispositivos y
    este es nuevo.
- **DELETE** `/v1/push/subscriptions` — borra la suscripción del usuario.
  - Request: `PushUnsubscribeIn = { endpoint: string (≤2048) }`.
  - Response **204** siempre (idempotente; una ajena no se borra y no se distingue).
- **POST** `/v1/push/test` — manda «Así te van a llegar los avisos.» (url `/tu`) a las
  suscripciones del usuario.
  - Response **202**: `PushTestOut = { sent: int }`, a cuántas llegó. `0` sin
    suscripciones o sin `VAPID_*`. Las que el servicio de push da por muertas (404/410) se
    borran.
  - Response 429: `PUSH_TEST_MAX_REQUESTS` (5) por `PUSH_TEST_WINDOW_SECONDS` (300) por
    `user_id`, con `Retry-After`; fail-open si Redis cae.
- **POST** `/v1/push/actions` — un botón del aviso de un recordatorio. **Sin sesión**: lo
  llama el service worker desde el origen de la web (mismo CORS que el resto de la API) y
  la autorización es el `action_token` que viajó dentro del aviso cifrado.
  - Request: `PushActionIn = { token: string (1..2048), action: "done" | "snooze" }`.
  - `done`: el recordatorio pasa a `done`. `snooze`: `remind_at` = ahora + 10 minutos y
    `status` = `pending` (el despacho lo vuelve a avisar, con un token nuevo).
  - Response **204**.
  - Response **401**: token inválido (firma, `aud` distinto de `push-action`, vencido, mal
    formado, o un access token de sesión).
  - Response **410**: el token ya se usó (es de un solo uso: el `jti` se reclama en Redis).
    Si aplicar el botón falla (la DB), el `jti` se suelta y el mismo token sirve otra vez;
    un 404 lo deja usado.
  - Response **404**: el recordatorio ya no existe o no es del dueño del token.
  - Response 422: `action` fuera del enum, `token` vacío o > 2048, campo extra (sin repetir
    el token).
  - Response 429: `PUSH_ACTION_MAX_REQUESTS` (30) por `PUSH_ACTION_WINDOW_SECONDS` (60)
    **por IP**, con `Retry-After`; fail-open si Redis cae.
  - Response **503**: Redis no está (el uso único falla cerrado).
- Response 401 (`config`, `subscriptions`, `test`): sin token / token inválido.
- Permisos: **usuario autenticado** (solo sus propias suscripciones); `actions`, el dueño
  del token de acción.
- Modos: todos.

**El aviso** (lo que descifra el service worker):
`{ title, body, url, tag, actions?, action_token? }`.

| Aviso | `title` | `body` | `url` | Botones |
|---|---|---|---|---|
| Recordatorio | su texto (≤ 80, con «…») | «Recordatorio · 19:34» (hora local) | `/hoy` | `done` «Hecho», `snooze` «En 10 minutos», con `action_token` (JWT de 24 h, un solo uso) |
| Evento | su título | «En 10 minutos · 16:00 · Aula 3» (lo que falta de verdad, hasta «En 1 hora»; el lugar, solo si tiene) | `/agenda?evento=<id>` | — |
| Resumen | «Tu día» | eventos, tareas y recordatorios del día | `/hoy` | — |
| Prueba | «Ynara» | «Así te van a llegar los avisos.» | `/tu` | — |

Cuándo salen el del evento y el resumen lo elige cada persona en `users.preferences`
(`notify_events_lead_min`, `notify_daily_time`): sin tocarlas, 10 minutos antes y desde las
08:30 de su hora local. El resumen sale hasta una hora y media después de la hora elegida, y el
servicio de push lo guarda para un dispositivo apagado solo hasta entonces. Quien cambia la hora
ese mismo día puede quedarse sin el de hoy: si la nueva ya pasó hace más de una hora y media, o
si el de la hora anterior ya salió, el próximo es el de mañana.

Por corrida, cada persona entra con hasta 20 eventos de una vez y 100 series, y se atiende el
primero de todas antes que el segundo de ninguna: una agenda enorme no atrasa a las demás.

## /v1/suggestions y /v1/recap (dashboard "Hoy" derivado)

Las DOS superficies restantes del dashboard **Hoy** que la web consumía contra mocks
(las prioridades `/v1/tasks` ya eran reales). **No** hay tabla ni persistencia: ambas
se **derivan** de las tareas y los eventos reales del usuario (`app/services/today.py`); la
generación con voz propia por **LLM** es la próxima fase (roadmap F, ver
`packages/shared-schemas/src/today.ts`). Contrato + decisiones en
[`../app/api/v1/today.py`](../app/api/v1/today.py). Mismo aislamiento + rate-limit que
`/v1/tasks` (es el MISMO dashboard).

- **GET** `/v1/suggestions` — sugerencias proactivas ("Ynara sugiere"): nudges de
  preparación de las próximas prioridades pendientes con horario (hasta 2). Tocarlas
  abre un chat para prepararlas.
  - Request: ninguno (el `user_id` sale del JWT).
  - Response 200: `SuggestionsResponse = { "items": SuggestionOut[] }` donde
    `SuggestionOut = { id, title, why, mode }` (`mode` ∈ Mode o `null`). `items` vacío
    es válido (la web oculta la sección): no se inventa contenido sin señal real.
- **GET** `/v1/recap` — recap del día (borrador derivado de lo que se completó hoy y los eventos de hoy).
  - Request: ninguno.
  - Response 200: `RecapOut = { pending, date, headline, highlights }`. `pending` es
    `true` solo si hay contenido (la web muestra el CTA "Recap pendiente" solo si
    `pending`); `false` si no hubo actividad. `headline` derivado (`null` si no hay
    nada). «Hoy» es el día en el huso de la persona (`users.time_zone`).
  - `highlights`, en orden: lo que se completó hoy (`Cerraste: X`, por `completed_at`; una
    tarea hecha de antes de que se guardara no aparece), los eventos de hoy, con cada fecha de
    una serie y sin los cancelados (`Tuviste: X` si ya terminó, `Hoy: X` si está pasando o es de
    día completo, `Más tarde: X, 21:00` si falta) y cuántos pendientes quedan. Hasta 5 líneas de tareas y 5 de eventos; si hay más, una línea
    dice cuántas.
  - Mira hasta 100 eventos: los de hoy y después las series más nuevas. Hay además un tope de
    trabajo entre todas (`MAX_SERIES_COST`, `app/core/recurrence.py`), que solo alcanza una agenda
    enorme; de una serie que quedó afuera cuenta solo su primera fecha.
- Response 401 (ambas rutas): sin token / token inválido.
- Response 429 (ambas rutas): rate-limit por `user_id` (bucket compartido del
  dashboard Hoy, `TASKS_*`).
- Permisos: **usuario autenticado** (solo sobre sus propios datos).
- Modos: todos.

## /v1/voice

Voz por API ([ADR-029](../../../docs/architecture/adrs/ADR-029-voz-por-api.md)): audio
→ texto (STT) y texto → audio (TTS). El backend es el único que habla con el proveedor
de voz (regla #4b): el front graba el micrófono y le manda el audio **al backend**,
nunca a un tercero. Contrato + decisiones en [`../app/api/v1/voice.py`](../app/api/v1/voice.py).

**El audio no se guarda** (ADR-029 D2): el entrante se lee a memoria, se transcribe y
se descarta; el saliente se reenvía al cliente a medida que llega. Nada de audio en
disco, en la base ni en logs. Los logs llevan una línea por request (usuario, sentido,
backend, bytes o caracteres, segundos de audio, latencia y resultado: `ok`, la clase
del error, `quota_exceeded`, `deadline`, `upload_timeout`, `client_disconnected` o
`aborted`), nunca la transcripción ni el texto.

Un turno hablado es: `POST /v1/voice/transcriptions` → el cliente manda el texto a
**`POST /v1/chat`** (o `/v1/chat/stream`) como cualquier mensaje escrito → `POST
/v1/voice/speech` con la respuesta. La transcripción **no** llama al chat: así el turno
pasa por los mismos controles que uno escrito (crisis, topes, memoria, persistencia).

- **POST** `/v1/voice/transcriptions` — transcribe un audio.
  - Request: el body es el **audio crudo** (no multipart: el multipart vuelca a disco),
    con su `Content-Type`. Tipos aceptados (los parámetros como `;codecs=opus` se
    ignoran): `audio/webm`, `audio/ogg`, `audio/mp4`, `audio/m4a`, `audio/x-m4a`,
    `audio/mpeg`, `audio/wav`, `audio/x-wav`.
  - Tope: `VOICE_MAX_AUDIO_BYTES` (2 MiB, una toma hablada: unos 5 minutos de Opus de
    navegador y a lo sumo ~1050 s estimados de cuota por pedido). Se rechaza por
    `Content-Length` antes de leer y, si viene en chunks, apenas el stream lo supera.
  - Response 200: `{ "text": string }`. Puede ser `""` (silencio): decide el cliente.
  - Response 415 `unsupported_media_type` (otro tipo o sin `Content-Type`), 413
    `audio_too_large`, 422 `audio_empty` (body vacío), 408 `voice_upload_timeout` (el
    audio no terminó de llegar dentro del plazo total: la demora es de la subida del
    cliente, por eso 408 y no 504).
  - Si el cliente corta la conexión mientras sube el audio, el backend deja de leer,
    no llama al proveedor ni reserva cuota, loguea `client_disconnected` y cierra con
    499. Nunca un 500. Nadie recibe ese 499 y uvicorn tampoco lo escribe en su log de
    acceso (el cliente ya no está): el registro es nuestra línea
    `voice call: ... outcome=client_disconnected`.
- **POST** `/v1/voice/speech` — sintetiza un texto.
  - Request: `{ "text": string }`, sin espacios alrededor, de 1 a
    `VOICE_MAX_SPEECH_CHARS` (2000, configurable hasta 4096) caracteres. Vacío, de más
    de 4096 o con otro campo → 422 de validación; sobre el tope configurado → 422
    `speech_too_long`.
  - Velocidad (B7): sale de `preferences.voice_speed` de la persona (`PATCH /v1/users/me`),
    acotada a `0.8..1.3`, y cada cliente la acota además al rango de su proveedor (OpenAI
    `speed` 0.25..4; ElevenLabs `voice_settings.speed` 0.7..1.2). Sin ajuste, o en 1.0, no
    se manda y va la del proveedor. Se lee después del rate-limit; si la base falla, sale
    a la velocidad normal.
  - Response 200: el audio en **streaming**, `Content-Type: audio/mpeg` (MP3),
    `Cache-Control: no-store`. Los errores del proveedor se detectan **antes** del 200
    (el backend espera los headers del proveedor), así que llegan como status HTTP y no
    como un audio cortado. Si el proveedor se corta a mitad del audio, el stream termina
    antes (el status ya salió).
  - El plazo total cubre hasta los **headers** del proveedor (el momento en que aceptó
    el pedido), no el audio entero: una vez que el 200 salió, el audio sigue llegando
    al ritmo del proveedor.
- Errores de las dos rutas: `detail = { code, message }` (el `message` es para mostrar):
  - 503 `voice_disabled`: el sentido está apagado (`VOICE_STT_BACKEND` /
    `VOICE_TTS_BACKEND` en `off`). El cliente cae a solo texto.
  - 503 `voice_unavailable`: el proveedor está caído o limitó la tasa; con
    `Retry-After` (segundos enteros) si el proveedor lo mandó.
  - 504 `voice_timeout`: el proveedor no respondió a tiempo, sea por el timeout de
    red de cada operación (`VOICE_TIMEOUT_S`, 30s) o por el plazo total del request
    (`VOICE_REQUEST_DEADLINE_S`, 60s, contado desde que pasan los chequeos con Redis
    —rate-limit y cuota— e incluyendo la subida del audio).
  - 429 `voice_quota_exceeded`: se agotó la cuota **diaria** del usuario para ese
    sentido; `Retry-After` con los segundos que faltan hasta la medianoche de Buenos
    Aires, cuando arranca el día siguiente. El `message` invita a seguir por escrito.
  - 422 `voice_rejected`: el proveedor no pudo procesar el pedido (p.ej. un audio
    ilegible).
  - 502 `voice_provider_error`: credencial rechazada, respuesta malformada u otro
    rechazo del proveedor (es de configuración, no del cliente).
- Response 401 (ambas): sin token / token inválido.
- Rate limit: por `user_id`, un bucket por sentido — `VOICE_STT_MAX_REQUESTS` (30) por
  `VOICE_STT_WINDOW_SECONDS` (60s) y `VOICE_TTS_MAX_REQUESTS` (30) por
  `VOICE_TTS_WINDOW_SECONDS` (60s); 429 con `Retry-After` (mismo shape que el resto de
  la API). fail-open si Redis cae.
- Cuota diaria: por `user_id` y por sentido, con el día cortado a la medianoche de
  `America/Argentina/Buenos_Aires` — `VOICE_DAILY_AUDIO_SECONDS` (1800 segundos de
  audio transcripto) y `VOICE_DAILY_SPEECH_CHARS` (20000 caracteres sintetizados).
  Se **reserva antes** de llamar al proveedor, con un INCRBY atómico: la transcripción
  reserva los segundos estimados por el tamaño del audio (y, antes de leerlo, ya corta
  si el día está agotado); la síntesis, los caracteres del texto. Si lo reservado no
  entra, se devuelve y sale 429, así que pedidos en paralelo no pueden pasar el tope
  entre todos. La reserva se queda aunque la llamada falle o venza el plazo (504, 503,
  502, 422: el proveedor puede cobrarla igual); solo se devuelve si el proveedor no
  llegó a llamarse. Qué acota exactamente: en el TTS, los caracteres pedidos;
  en el STT, los segundos **estimados** por tamaño a 16 kbit/s (2000 bytes por
  segundo), reservados antes de llamar y ajustados a los reales solo si el proveedor
  los informa (los `gpt-4o-*-transcribe`, el default, no los informan). Con audio de
  24-32 kbit/s la estimación cuenta de más; con audio de bitrate más bajo (8 kbit/s)
  los segundos reales pueden ser hasta ~2x lo estimado. Si Redis cae, la cuota hace
  fail-open: no hay tope hasta que vuelve.
- Proveedores: STT y TTS se eligen por separado (`off`, `fake`, `openai`,
  `elevenlabs`); en production ninguno puede ser `fake`. Configuración en
  [`docs/operations/DEPLOY.md`](../../../docs/operations/DEPLOY.md).
- Permisos: **usuario autenticado**.
- Modos: todos (la voz no cambia el modo; lo decide el chat).

## /v1/billing

Planes y cobro con Mercado Pago (ADR-043). Premium es solo más uso: topes diarios más altos
de chat y voz, las mismas funciones para todos. Lógica en
[`../app/services/billing.py`](../app/services/billing.py) y
[`../app/services/plans.py`](../app/services/plans.py), cliente HTTP en
[`../app/integrations/mercadopago.py`](../app/integrations/mercadopago.py) y router en
[`../app/api/v1/billing.py`](../app/api/v1/billing.py). Mirror Zod en
`packages/shared-schemas`.

- **Apagado por default** (`BILLING_ENABLED=false`): `GET /me` responde igual (plan
  gratuito o el Premium otorgado por el admin) y el checkout da **404** `billing_disabled`
  sin hablarle a Mercado Pago. `BILLING_ENABLED` decide solo las altas: con las
  credenciales cargadas (`MP_ACCESS_TOKEN`), sync, baja y webhook (este, con
  `MP_WEBHOOK_SECRET`) siguen andando para las suscripciones que ya existen. Sin
  credenciales, todos dan 404 `billing_disabled` sin llamadas. Los topes de Premium valen
  igual con el cobro apagado.
- Premium sale solo de un **cobro confirmado** (ADR-043 D5): un pago autorizado `approved`
  o `summarized.charged_quantity ≥ 1` con `last_charged_date`; extiende `premium_until` a
  `min(cobro + 31 días, ahora + 62 días) + BILLING_GRACE_DAYS`, nunca lo acorta. Sin cobro,
  pasar a `authorized` da como mucho `ahora + BILLING_GRACE_DAYS`, y solo si la persona no tuvo otra suscripción en los últimos 31 días.
  Un preapproval que no es del plan propio (monto, `ARS`, cada 1 mes) se ignora, y las
  fechas de Mercado Pago fuera de `[ahora − 31 días, ahora + 62 días]` también.
- El plan es Premium mientras `users.premium_until > now()`. Topes: gratuita =
  `CHAT_DAILY_TOKEN_LIMIT`, `CHAT_DAILY_COST_LIMIT_USD`, `VOICE_DAILY_AUDIO_SECONDS`,
  `VOICE_DAILY_SPEECH_CHARS`; Premium = los mismos con prefijo `PREMIUM_` (600000, 6.0,
  5400, 60000), cada uno al menos el de la gratuita. Los aplican `/v1/chat` y `/v1/voice`.
- Los errores llevan `{ "detail": { "code", "message" } }`; el `message` nunca trae texto de
  Mercado Pago ni el mail. `502 billing_provider_error`: Mercado Pago no respondió o rechazó
  el pedido.
- Privacidad (regla #4): a Mercado Pago van el mail del pagador, el monto y un
  `external_reference` opaco (`subscriptions.id`), nunca el `user_id`. El mail no se guarda.

- **GET** `/v1/billing/me` — el plan y el uso de hoy. No le habla a Mercado Pago.
  - Response 200: `BillingMeOut = { plan: "free" | "premium", premium_until: datetime | null, billing_enabled: bool, price_ars: int, subscription: { status: "pending" | "authorized" | "paused" | "cancelled", next_payment_date: datetime | null, cancelled: bool } | null, usage: { chat_percent: 0..100, voice_percent: 0..100, voice_minutes_used: int, voice_minutes_limit: int }, premium_usage: { chat_multiplier: int ≥ 1, voice_minutes_limit: int ≥ 0 } }`.
  - `premium_usage` (siempre presente) dice cuánto más uso trae Premium, para la web: `chat_multiplier` = `PREMIUM_CHAT_DAILY_COST_LIMIT_USD / CHAT_DAILY_COST_LIMIT_USD` redondeado (con los defaults, 6.0 / 2.0 = 3), o el cociente de los topes de tokens si el de plata está apagado, nunca menos de 1; `voice_minutes_limit` = piso de `PREMIUM_VOICE_DAILY_AUDIO_SECONDS / 60` (con el default, 90).
  - `premium_until` es `null` si ya venció. `subscription` es la más reciente que no es `pending` o, si es la única, la `pending`. `chat_percent` es el mayor entre plata y tokens del tope del plan; `voice_percent`, el mayor entre el audio dictado y los caracteres hablados. Los dos se redondean para abajo: 100 es que se llegó al tope. `voice_minutes_used` son los segundos transcriptos de hoy redondeados para arriba (hasta el tope) y `voice_minutes_limit` el tope del plan en minutos enteros.
- **POST** `/v1/billing/checkout` — arranca la suscripción mensual en el checkout alojado de Mercado Pago.
  - Request: `{ payer_email?: email }`. Sin él, el mail de la cuenta. Tiene que ser el de la cuenta de Mercado Pago que paga, o Mercado Pago rechaza el pago.
  - Crea la fila `pending` y un preapproval sin plan (`POST /preapproval`, `status: "pending"`, `reason` «Ynara Premium», `external_reference` = `subscriptions.id`, `auto_recurring { frequency: 1, frequency_type: "months", transaction_amount: BILLING_PREMIUM_PRICE_ARS, currency_id: "ARS" }`, `back_url` = `{WEB_APP_URL}/tu?plan=vuelta`, `X-Idempotency-Key` = el id de la fila).
  - Response 201: `{ init_point: url https }`. Una `pending` de hace menos de 2 minutos que Mercado Pago sigue dando como `pending` se reusa (doble toque); una más vieja o una `paused` se dan de baja en Mercado Pago antes de crear la nueva.
  - Antes de tocar una suscripción viva, la re-pide a Mercado Pago y la aplica: si quedó `authorized` (se pagó en otra pestaña), 409 y no la da de baja.
  - Response 409 `subscription_active`: ya hay una `authorized`. 409 `checkout_in_progress`: otro checkout de la misma cuenta está en curso (marca de 60 s en Redis; si Redis no responde, sigue). 422 `payer_email_required`: ni el body ni la cuenta tienen mail. 502 si Mercado Pago falla (la fila queda `cancelled`). 404 con el cobro apagado.
  - Response 429: límite por `user_id`, compartido con `/sync` (`BILLING_CHECKOUT_MAX_REQUESTS` = 10 por `BILLING_CHECKOUT_WINDOW_SECONDS` = 600 s), `detail` neutro + `Retry-After`; fail-open si Redis cae.
- **POST** `/v1/billing/sync` — re-pide a Mercado Pago las suscripciones vivas del usuario y las aplica (la vuelta del checkout, sin esperar el webhook).
  - Response 200: el mismo cuerpo que `/me`. 502 si Mercado Pago falla. 429: el límite de checkout. 404 sin credenciales.
- **POST** `/v1/billing/cancel` — da de baja las suscripciones vivas (`PUT /preapproval/{id}` con `{"status": "cancelled"}`). No toca `premium_until`: el período pagado sigue.
  - Response 204. 404 `no_active_subscription` si no hay ninguna viva. 502 si Mercado Pago falla. 404 `billing_disabled` sin credenciales (con el cobro apagado y credenciales, la baja anda). Sin rate-limit (dar de baja tiene que ser simple, Res. 316/2018).
- **POST** `/v1/billing/webhooks/mercadopago` — notificaciones de Mercado Pago. **Sin sesión**.
  - Firma: header `x-signature` (`ts=…,v1=…`), `x-request-id` y `data.id` del query string. Manifiesto `id:{data.id en minúsculas};request-id:{x-request-id};ts:{ts};` (las partes que faltan se omiten), HMAC-SHA256 hex con `MP_WEBHOOK_SECRET`, comparado en tiempo constante, y el `ts` a menos de 300 s de ahora (segundos o milisegundos). Sin firma válida o con un `ts` viejo: **401** `invalid_signature`, sin llamar a Mercado Pago.
  - Antes de la firma, rate-limit por IP real (120 por 60 s; detrás del proxy de confianza, la de `REAL_IP_HEADER`): **429** con `Retry-After`, fail-open si Redis cae. Después de la firma, cada `x-request-id` se procesa una sola vez (`SET NX` en Redis, 10 minutos): uno repetido es un 200 sin llamadas; si Redis no responde, se procesa igual (es idempotente).
  - Nunca se cree el cuerpo: con `type`/`topic` `subscription_preapproval` (o `preapproval`) se re-pide `GET /preapproval/{data.id}`; con `subscription_authorized_payment`, `GET /authorized_payments/{data.id}` y de ahí su `preapproval_id` y si su pago quedó `approved`. Se mapea por `external_reference` y se aplica con `apply_preapproval` (idempotente; `cancelled` es terminal; extiende `premium_until` solo con un cobro confirmado, ver arriba).
  - Response 200: aplicado, o ignorado (otro tópico, un id con forma rara, un recurso que Mercado Pago no conoce, una referencia que no es nuestra). **503** `billing_provider_unavailable` si Mercado Pago no respondió al re-pedir: así reintenta la notificación (y su `x-request-id` queda libre para el reintento). 404 sin `MP_ACCESS_TOKEN` o sin `MP_WEBHOOK_SECRET`.
- Reconciliación: Celery beat diario (`workflows.reconcile_subscriptions`, que encola `workflows.reconcile_subscription` por suscripción viva) re-pide y aplica todo, por si un webhook no llegó. Corre con credenciales, aunque el cobro esté apagado.
- Permisos: **usuario autenticado** (salvo el webhook). Modos: todos.

## /v1/admin

Panel admin interno (subpaquete [`../app/api/v1/admin/`](../app/api/v1/admin/)): 7 GET de
**métricas read-only** del dashboard más la lista de personas. Contrato + decisiones en
[`metrics.py`](../app/api/v1/admin/metrics.py) + el service
[`admin_metrics.py`](../app/services/admin_metrics.py).

Invariantes transversales:

- **Gate de admin** (`get_current_admin`, `app/core/deps.py`): firma/exp/type/blocklist
  del JWT + flag `users.is_admin` **o** bootstrap (`str(user_id) in
  ADMIN_BOOTSTRAP_IDS`). Sin admin → **401 estático** (mismo `detail` que credenciales
  inválidas; sin oráculo de "existe pero no es admin", regla #4). También 401 pasados
  `ADMIN_SESSION_MAX_MINUTES` desde que se entró (`auth_time`): renovar el token no lo estira.
- **Solo lectura** (salvo los códigos de invitación y el plan de una cuenta, abajo): las métricas no mutan ni
  encolan. Un solo GET escribe: `/admin/people` anota cada lectura en `admin_audit`. Todo es COUNT/GROUP BY on-the-fly (sin agregados precalculados). No hay rate-limit aplicativo (acceso de operador).
- **Privacidad (regla #4)**: NUNCA se descifra contenido de memoria; el audit del panel
  NUNCA expone `record_hash` ni `target_id` (ausentes del SELECT y del schema). Los UUID
  que viajan (id de audit / episodic) son opacos, sin email ni PII. La única excepción es
  `/admin/people`, que muestra el nombre y el mail **tapado** (enmienda de
  [ADR-017](../../../docs/architecture/adrs/ADR-017-admin-app-observabilidad-control-plane.md)).
- **Query `range`** ∈ `{24h, 7d, 30d, 90d}` (default `7d`) en los 5 endpoints de
  métricas y en `/admin/people`; `/admin/system` **no** toma rango (runtime/config) y
  `/admin/usage` toma `days`. Fuera de rango → 422.
- **Días y ventanas** en `America/Argentina/Buenos_Aires`, como `/admin/usage`: `7d`, `30d`
  y `90d` son los últimos N días de calendario contando hoy (desde la medianoche local) y
  `24h` es rodante. Cada `delta` compara contra los mismos N días corridos para atrás,
  `[start − N días, ahora − N días)`, y trae `{ pct, direction, previous }`, con `previous`
  = el valor crudo de ese período (en los KPIs acumulativos `users_total` y `memories`, lo
  que había antes de `start`).
- **Honestidad de dato** (gaps del schema): DAU/WAU/MAU son **aproximados** por sesiones
  (`is_approximate=true`; no hay `last_seen`); la conversión efímero→registrado es
  **estimada** (`is_estimate=true`; no hay timestamp de conversión); la duración por modo
  cuenta solo sesiones cerradas.

- **GET** `/v1/admin/overview?range=7d` — KPIs + serie de sesiones + mix de modos + preview de audit.
  - Response 200: `AdminOverviewOut = { kpis{users_total, sessions, memories, audit_events}, sessions_series: TimePoint[], mode_mix: {mode, value}[], audit_preview: {id, created_at, operation, target_layer, origin_mode, sensitive}[] }`. `memories` = suma de las 3 capas. El `audit_preview` **no** incluye `record_hash`/`target_id`.
- **GET** `/v1/admin/users?range=7d` — actividad aproximada, heatmap, conversión, signups.
  - Response 200: `AdminUsersOut = { activity{dau, wau, mau, is_approximate}, heatmap: {date, count, level}[], conversion{ephemeral, registered, conversion_pct, is_estimate}, signups: {date, count}[], people: { total, new, previous_new, active, previous_active, active_series: TimePoint[] } }`. DAU/WAU/MAU = COUNT(DISTINCT user_id) sobre `sessions.started_at` en las ventanas `24h`/`7d`/`30d` (proxy); su `spark` son personas distintas por día.
  - `people` es del rango pedido: `total` = todas las cuentas; `new` = creadas en el rango; `active` = personas distintas con una sesión iniciada en el rango; `active_series` = personas distintas por día. Los `previous_*` son del período anterior.
- **GET** `/v1/admin/people?range=7d&limit=50&offset=0` — las cuentas, con su actividad y su costo en el rango. `limit` 1..100 (default 50), `offset` 0..1.000.000; fuera de rango → 422.
  - Response 200: `AdminPeoplePage = { total, items: AdminPersonRow[] }` donde `AdminPersonRow = { user_id, display_name, email_masked, joined_at, last_chat_at, sign_in: ("password" | "google")[], onboarding_completed, is_team, plan, premium_until, chats, active_days, cost_micros, cost_incomplete }`. `total` son todas las cuentas. Orden: `last_chat_at` DESC con los `null` al final y, si empatan, `user_id` ASC.
  - `last_chat_at` (de siempre, no del rango) = lo más nuevo entre `started_at` y `ended_at` de sus sesiones y su último turno guardado. `is_team` = `is_admin` o en `ADMIN_BOOTSTRAP_IDS`. `plan` es el de hoy.
  - Del rango: `chats` (sesiones iniciadas), `active_days` (días locales con una) y `cost_micros` (micro-USD guardados en `llm_usage_daily`; con `24h`, los días enteros de ayer y hoy, porque el uso se guarda por día). `cost_incomplete` = hubo llamadas estimadas o sin costo, con el criterio de `/admin/usage`.
  - **Privacidad**: `email_masked` lleva las 2 primeras letras (1 si la parte local tiene 3, ninguna si tiene menos) y el dominio a la vista: `so•••@gmail.com`. El mail entero no sale de `mask_email`. `display_name` es texto libre: un mail adentro sale tapado igual, y el nombre entero va en `null` si le queda otra arroba, si tiene un mail escrito con palabras (`arroba`, `(at)`) o si contiene la parte local del mail de la cuenta (salvo que sea solo letras). Nada de contenido.
  - **Auditoría**: cada lectura deja una fila en `admin_audit` (`action` = `people.list`, `target_type` = `user`, sin `target_id`, `meta` = `{ range, limit, offset }`, sin datos de las personas). Si no se puede anotar, la lista no sale.
- **GET** `/v1/admin/modes?range=7d` — mix de sesiones por modo + duración media por modo.
  - Response 200: `AdminModesOut = { total, mix: {mode, sessions, pct}[], duration: {mode, avg_minutes, closed_sessions, open_sessions}[] }`. Duración = AVG(`ended_at - started_at`) solo sobre cerradas; abiertas contadas aparte.
- **GET** `/v1/admin/moat?range=7d` — conteos por capa + crecimiento + salud procedural + consolidación. **Cero descifrado**.
  - Response 200: `AdminMoatOut = { counts{semantic, episodic, procedural}, deltas{...}, growth: {key, points: TimePoint[]}[], procedural{stale_count, healthy_count, confidence_buckets: {range, count}[]}, consolidation{backlog, recent_episodic: {id, occurred_at, is_sensitive}[]} }`. `backlog` = sesiones cerradas sin episódica consolidada. `recent_episodic` es solo metadata (sin `summary`).
- **GET** `/v1/admin/audit?range=7d&operation=&target_layer=&origin_mode=&origin_model_id=&sensitive=&limit=50&offset=0` — página de audit filtrable.
  - Response 200: `AdminAuditPage = { items: AdminAuditRow[], total, sensitive_pct }` donde `AdminAuditRow = { id, created_at, operation, target_layer, origin_mode, origin_model, origin_model_id, origin_tool, sensitive }`. **SIN `record_hash` ni `target_id`** (omitidos del SELECT y del schema, regla #4). `total` es el conteo completo que matchea los filtros; `sensitive_pct` el porcentaje sensible dentro del total filtrado. Orden `created_at` DESC y, si empatan (filas de una misma transacción), `id` ASC; paginación `limit` (1..100, default 50) / `offset` (≥0). Fuera de rango → 422.
  - Modelo de origen (ADR-028): `origin_model_id` es el id que informó el proveedor (o el alias, si el cliente no informa uno; o `consolidacion`, si esa clave está declarada, ADR-044) y `origin_model` el enum de antes (`gemma`/`qwen`), que solo traen las filas viejas. El filtro `origin_model_id` compara por igualdad exacta y deja afuera las filas viejas. Acepta lo mismo que guarda `AuditStore.record`: de 1 a 200 caracteres imprimibles, sin espacios en los bordes; un valor vacío, más largo, con espacios en los bordes o con caracteres no imprimibles (NUL y otros controles incluidos) → 422. `origin_model` ya no es un filtro: si llega, se ignora. Como en `/system`, el id de modelo es config del operador, no un dato del usuario.
- **GET** `/v1/admin/usage?days=7` — tokens y costo estimado del modelo por día, usuario y modelo (`llm_usage_daily`), con el tope vigente y el gasto del mes contra el presupuesto.
  - Query `days` ∈ 1..90 (default 7; `1` = solo hoy). Fuera de rango → 422. El día se corta en `America/Argentina/Buenos_Aires`, el mismo del tope.
  - Response 200: `AdminUsageOut = { daily_token_limit, timezone, days, since, today, monthly_budget_usd, month: UsageMonth, rows: UsageDayRow[] }` donde `UsageDayRow = { day, user_id, model, prompt_tokens, completion_tokens, total_tokens, calls, unknown_calls, cost_micros, model_priced, estimated_calls, estimated_cost_micros, uncosted_calls, plan }` y `UsageMonth = { start, cost_micros, estimated_calls, estimated_cost_micros, uncosted_calls }`. `since` y `today` son el primer y el último día del período (inclusive). Orden: día DESC y, dentro del día, `total_tokens` DESC. `prompt_tokens` incluye la caché de prompts. `unknown_calls` son llamadas que respondieron sin informar el uso (están en `calls` pero no en los tokens: desconocido, no cero). `model` es el id que informó el proveedor.
  - Costo en micro-USD (1 USD = 1.000.000), estimado con los precios de `app/llm/pricing.py` al momento de sumar el uso. `cost_micros` es solo lo guardado; lo que le falta va aparte, sin sumar:
    - `estimated_calls` / `estimated_cost_micros`: llamadas sin uso informado de un modelo con precio y lo que les cobra el tope diario (el contexto más grande de los alias, a precio de entrada; `unknown_calls_cost_micros`, compartida con `spend_on`). Es una estimación conservadora, no una medición.
    - `uncosted_calls`: llamadas sin costo guardado ni estimado, porque el modelo no tiene precio (`model_priced=false`) o porque la fila es anterior a que se guardara el costo (migración `20261208_1300`, sin backfill). Una fila que ya tenía uso el día de ese deploy y siguió sumando después quedó con el costo parcial y no se distingue.
  - `month`: el mes calendario en curso de todos los usuarios, desde el día 1 en `timezone`, sin importar `days`. `monthly_budget_usd` = la constante `LLM_MONTHLY_BUDGET_USD` (100) de `app/core/constants.py`, no una variable de entorno: solo informativo, no corta nada.
  - `plan` ∈ `{free, premium}`: el plan de la cuenta **hoy** (`users.premium_until`), no el que tenía ese día. Sale del mismo `SELECT` que las filas.
  - Cuenta los turnos del chat, el clasificador del modo, la consolidación de memoria (turno y sesión) y la pasada del agente. **No** cuenta la voz (sus cuotas viven en Redis, en segundos y caracteres, y no se guarda un costo), los embeddings ni el playground. El uso de una cuenta borrada se borra con ella (`ON DELETE CASCADE`), así que tampoco está.
  - **Privacidad**: solo contadores, plan y `user_id` opaco (sin email, nombre ni texto).
- **GET** `/v1/admin/system` — salud de infra + guard anti-prod + inventario de runtime + proveedores de IA. **Sin** `range`, sin queries de negocio.
  - Response 200: `AdminSystemOut = { guard{active, db_target, is_prod_in_dev}, services{postgres{up, latency_ms, detail, checked_at}, redis{...}}, runtime{models, modes, schema_head, build_version}, ai{llm{backend, providers: SystemLlmProvider[]}, embeddings{backend, host, model, dim, status}} }` donde `SystemLlmProvider = { name, host, models: {alias, model_id}[], status, last_call: { last_ok_at, last_error_at, last_error_kind } | null }`, `backend` ∈ `{fake, api}` y `status` ∈ `{ok, down, unconfigured}`. `db_target` es solo el **host** (nunca el connection string con credenciales, regla #2). Postgres = `SELECT 1`; Redis = `PING` al singleton `app.state.redis`; `schema_head` = head de Alembic.
  - Bloque `ai` (ADR-028): un elemento de `providers` por entrada de `LLM_PROVIDERS`, en su orden (el primero es el principal; el resto, el respaldo), con sus alias → id de modelo ordenados por alias; si declara claves opcionales (un modo, `clasificador` o `consolidacion`, ADR-044), van en la misma lista. Solo salen las que declara cada uno: el que no declara una la sirve con su alias. `embeddings` lleva el `EMBEDDING_MODEL` configurado (default `BAAI/bge-m3`) y `dim` = `EMBEDDING_DIM` (1024). Con backend `fake` no se sondea a nadie: `status=unconfigured`. Con `api`, cada request sondea en paralelo el `health()` de cada proveedor y el de embeddings (lo hace el cliente de cada uno en `app/llm/clients/providers/`, regla #4b, con un timeout corto de 5 s): `ok` si respondió, `down` si no o si el sondeo levantó. Un proveedor caído demora la respuesta hasta ese timeout.
  - `last_call`: cómo terminaron las últimas llamadas **reales** a ese proveedor (chat, consolidación y playground), sin llamar al modelo: `status` da `ok` aunque la cuenta no tenga crédito. `last_ok_at` y `last_error_at` son datetime o `null`; `last_error_kind` ∈ `{no_credit, auth, rate_limit, unavailable, other}` o `null` (`no_credit` incluye el tope de gasto de la cuenta). El más nuevo de los dos dice cómo está. Lo anota el `ResilientClient` en Redis con TTL de 7 días: el error siempre; el ok, a lo sumo cada 5 segundos por proceso (o enseguida si lo anterior fue un error). Los errores del request (contexto excedido, 400 común) no cuentan. La pasada del agente (`agent_pass`), los embeddings y la voz **no** anotan su resultado. `null` si no hay registro o Redis no responde.
  - **Privacidad**: de cada URL base sale solo el **host** (sin esquema, puerto, path ni credenciales; `unknown` si no se puede leer, y `host=null` en embeddings sin `EMBEDDING_BASE_URL`), **nunca** una API key. A diferencia de `/serving`, acá sí viajan los ids de modelo de `LLM_PROVIDERS`: son config del operador, no datos de usuario.

### Códigos de invitación (registro por invitación, apagado por default)

Alta, listado con su uso y baja de los códigos que exige `POST /v1/auth/register` con
`AUTH_INVITE_REQUIRED` prendido. Contrato en
[`invites.py`](../app/api/v1/admin/invites.py) + el service
[`invites.py`](../app/services/invites.py). Tocan solo la tabla operativa
`invite_codes` y dejan el alta y la baja en
`admin_audit` (`action` = `invite_code.create` / `invite_code.deactivate`, `target_id` =
id del código, `meta` sin el código). Mismo gate de admin (401 estático).

- **GET** `/v1/admin/invite-codes` — los códigos con su uso, del más nuevo al más viejo (hasta 500).
  - Response 200: `InviteCodeList = { items: InviteCodeOut[] }` donde `InviteCodeOut = { id, code, max_uses, uses, remaining, is_active, expires_at, created_at, status }` y `status` ∈ `{active, exhausted, expired, inactive}` (la baja manda sobre el resto).
- **POST** `/v1/admin/invite-codes` — crea un código.
  - Request: `InviteCodeCreate = { code?: string (8..32, letras/dígitos/guiones; se normaliza a mayúsculas), max_uses: int (1..10000), expires_at?: datetime con zona horaria, a futuro }`. Sin `code`, el service genera 10 caracteres al azar sin ambiguos (`secrets`).
  - Response 201: `InviteCodeOut`. 409 si el código ya existe. 422 validación.
- **DELETE** `/v1/admin/invite-codes/{invite_id}` — baja lógica (`is_active=false`), idempotente.
  - Response 204. 404 si no existe. Los usuarios que ya se registraron con el código no se tocan.

### Plan de una cuenta (Premium otorgado a mano, ADR-043)

Contrato en [`plans.py`](../app/api/v1/admin/plans.py) + `set_premium_until` en
[`billing.py`](../app/services/billing.py). Escribe solo `users.premium_until` y deja el
cambio en `admin_audit` (`action` = `user.plan.set`, `target_type` = `user`, `target_id` =
id opaco de la cuenta, `meta` = `{ premium_until }`, **nunca el mail**). Un mail sin cuenta
también queda registrado (`action` = `user.plan.not_found`, sin `target_id` y sin el
mail). Mismo gate de admin (401 estático). Vale con el cobro apagado.

- **PATCH** `/v1/admin/users/plan` — pone o saca el Premium de la cuenta de un mail.
  - Request: `AdminPlanIn = { email: email, premium_until: datetime con zona horaria | null }`. El mail se compara sin espacios y en minúsculas. `null` (o una fecha pasada) deja la cuenta en la gratuita. Pisa el valor que hubiera, también uno extendido por un cobro.
  - Response 200: `AdminPlanOut = { plan: "free" | "premium", premium_until: datetime | null }`. 404 `user_not_found` si no hay una cuenta con ese mail. 422 validación (una fecha sin zona horaria también). 429 con `Retry-After`: más de 30 cambios por admin en 600 s (fail-open si Redis cae).
  - Es `PATCH` y no `PUT`: el CORS del backend no permite `PUT`.

### Playground admin (F1 ADR-018)

Inventario de serving read-only + chat de prueba aislado. **Sin** `range`. Contrato +
lógica del handler en el docstring de
[`../app/api/v1/admin/playground.py`](../app/api/v1/admin/playground.py). Privacidad
(regla #4): el serving **nunca** expone
`base_url`, ids de modelo de los proveedores ni credenciales; el playground **no persiste nada** (sin `DbSession`) y
**nunca** ecoa el payload crudo de un `LlmError` (el `detail` del error es solo
`type(exc).__name__`).

- **GET** `/v1/admin/serving` — estado read-only del serving: config estática (`ynara.config.json` + settings) + salud runtime agregada (`await llm_client.health()`). **Sin** `range`.
  - Response 200: `ServingOut = { backend: "fake"|"api", is_real, serving_healthy, request_timeout_s, low_perf_available, models: ServingModelOut[], embedder, reranker }` donde `ServingModelOut = { alias, role, writes_memory, context_tokens, healthy, default_thinking }`: un elemento por alias de `ynara.config.json[models]` (`conversacional` | `agente`), con su presupuesto de contexto en `context_tokens`. `request_timeout_s` es el timeout por request de la factory (`PROVIDER_REQUEST_TIMEOUT_S`, 20 s). `embedder` es el backend de embeddings configurado (`"fake"` | `"api"`, etiqueta neutra sin exponer el id del modelo del proveedor) y `reranker`, `"passthrough"` (`RERANKER_PASSTHROUGH`, ADR-028 D5). **SIN `base_url`, ids de modelo de los proveedores ni credenciales** (regla #4). Con `backend=fake`: `serving_healthy=true` (el Fake reporta sano) pero `is_real=false` y `low_perf_available=false` (la UI usa `is_real` para advertir "serving real no disponible"). `healthy` por modelo = `health().healthy` ∧ `serves_model(alias)`. `default_thinking` = `false` conversational / `true` agent: es la intención por rol (ADR-028 D3); el cliente pide `reasoning_effort` solo para `true` y solo si el proveedor lo soporta.
- **POST** `/v1/admin/playground` — completion ad-hoc **sync** contra un modelo elegido, llamando `llm_client.complete()` **directo** (sin `route()`/`run_tool_loop()`, sin `DbSession`): cero sesión/memoria/tools/consolidación. **Aislamiento total**.
  - Request: `PlaygroundIn = { model: string (alias "conversacional"|"agente"), mode?: string|null, message: string (1..4000), system_prompt?: string|null, params: PlaygroundParams, thinking?: bool|null }` donde `PlaygroundParams = { max_tokens: int (1..4096, default 1024), temperature: float (0..2, default 0.7), low_perf: bool (default false) }`. System prompt = `system_prompt` > `load_prompt(mode)` (si hay `mode`) > default neutro. `thinking` `null` → default por role (`false` conversational / `true` agent).
  - **Preset "bajo rendimiento"** (`params.low_perf=true`): pisa `max_tokens=min(256, …)`, `temperature=min(0.2, …)`, `thinking=false`, `timeout_s=10`. El timeout del preset nunca pasa el de la política (`PROVIDER_REQUEST_TIMEOUT_S`, 20 s): el `ResilientClient` lo aplica a cada intento, y uno más largo agotaría el presupuesto antes de probar el respaldo. Es un preset **per-request** (no muta el serving global, F1 vs F2).
  - Response 200: `PlaygroundOut = { text, finish_reason, model_name, prompt_tokens, completion_tokens, latency_ms, thinking_used, thinking, trace }`. `thinking_used` = el thinking efectivo aplicado (override/preset/default por role), para mostrar en la UI.
  - **Fase A (trace del playground, aditivo)**: `text` viaja **limpio** (sin el bloque `<think>...</think>`); el razonamiento crudo del modelo (con tags) va aparte en `thinking: string|null` (`null` si el modelo no emitió `<think>`). `trace: TraceStep[]` lleva los 3 pasos observables del lifecycle — `TraceStep = { name, detail, duration_ms?: float|null }` con `name ∈ { "request", "thinking", "completion" }`: `request` (alias + `max_tokens`/`temperature` **efectivos** + `· preset low_perf` si aplica), `thinking` (`on`/`off`), `completion` (`finish_reason` + tokens totales, `duration_ms` = `latency_ms`). **Sigue siendo `complete()` directo** (sin tool-loop). Privacidad (regla #4): `trace[*].detail` y `thinking` **nunca** llevan `base_url`, el system prompt ni `str(exc)` — solo params públicos + metadata del `CompletionResult`.
  - Response 422: `model` fuera del catálogo de alias (`detail: "modelo no servido"`), `mode` desconocido (`detail: "modo desconocido"`), o validación del body (`message` vacío/>4000, params fuera de rango).
  - Response 409: backend fake (`detail: "serving real no disponible"`) — corta **antes** de llamar `complete()` para no reventar contra el Fake del lifespan (sin respuestas encoladas → `AssertionError`/500). El playground es útil solo con `LLM_BACKEND=api`.
  - Response 502/503/504: mapeo de la familia `LlmError` del cliente real, **sin ecoar el payload** (regla #4: `detail = type(exc).__name__`): `LlmTimeoutError`→504; `LlmUnavailableError`/`LlmOverloadedError`→503; `LlmContextOverflowError`/`LlmBadRequestError`/`ModelNotServedError`→422; genérico `LlmError`→502.
- **POST** `/v1/admin/playground/stream` — igual que el probe **sync** pero por **SSE** (`text/event-stream`), token por token. Mismo `PlaygroundIn`.
  - Eventos: `token` → `{ delta: string }` (chunk de texto); `reasoning` → `{ delta: string }` (canal de razonamiento **separado**: se emite solo si el proveedor lo devuelve); `done` → `{ finish_reason, model_name, completion_tokens, latency_ms, tokens_per_second, thinking_used, thinking }`; `error` → `{ code, message }` (neutro, sin `str(exc)`, regla #4). `completion_tokens` se cuenta como chunks con `delta` no vacío. Mismos 409/422/502/503/504 que el sync.
- **POST** `/v1/admin/playground/agent` — tool-loop **observado** (Fase B, ADR-019). Mismo `PlaygroundIn`. **Invariante de no-efecto**: registry SIN `memory_registry` y sin `DbSession` → las tools (`calendar`/`reminder`) son stubs `not_wired` (cero efecto real: ni memoria, ni sesión, ni consolidación).
  - Response 200: `PlaygroundAgentOut = { text, finish_reason ("stop"|"max_iterations"), model_name, actions: ToolCallOut[], thinking?, trace? }` donde `ToolCallOut = { id, name, arguments, result }` (las tool-calls observadas con su resultado `not_wired`). Mismos 409/422/502/503/504 que el sync.
- Response 401 (todas las rutas): sin token / token inválido / user no admin.
- Permisos: **admin** (flag `is_admin` o `ADMIN_BOOTSTRAP_IDS`).

---

Toda ruta nueva agrega entrada acá en el mismo PR.
