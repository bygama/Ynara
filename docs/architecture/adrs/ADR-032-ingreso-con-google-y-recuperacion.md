# ADR-032: Ingreso con Google y recuperación de contraseña con código del admin

## Estado

Aceptado

<!-- Aprobado por Mateo el 2026-12-02 en el PR #547. -->

> Enmendado por [ADR-034](./ADR-034-recuperar-la-contrasena-por-mail.md): el código de
> recuperación (D4) lo pide la persona y le llega por mail; el admin ya no lo genera.

> Nota de implementación (D5): la copia de la época se lee con un método nuevo del
> `TokenStore`, `session_status`, en el mismo `MGET`; `auth_status` queda como estaba. El
> corte (`bump_session_epoch`) commitea él mismo, al final del cambio, y si el commit
> falla deshace la copia en Redis.

> Actualización (2026-12-29): con la sesión abierta, desde Vos, se puede cambiar la
> contraseña (con la actual), crear una si la cuenta entró con Google (volviendo a entrar con
> Google, como en D6) y cerrar las otras sesiones. Las tres suben la época (D5) y devuelven
> tokens nuevos para la sesión que lo pidió. Cerrar las otras pide además el refresh vigente
> de esa sesión: con un access robado no alcanza. Los tokens llevan `auth_time`, cuándo se
> entró de verdad; renovarlos no lo cambia, y contra él mide el panel de admin la antigüedad
> de la sesión.

Enmienda [ADR-017](./ADR-017-admin-app-observabilidad-control-plane.md) (D4: el panel genera
códigos de recuperación para una cuenta identificada por su mail).

## Fecha

2026-12-02

## Contexto

Ynara se comparte por link con conocidos y profesores, y entrar tiene que ser lo más fácil
posible: el registro ya no pide código de invitación (`AUTH_INVITE_REQUIRED` apagado por
default). Faltan dos piezas para que entrar no dependa de recordar una contraseña:

- **Ingreso con Google.** Hoy la única forma de entrar es mail y contraseña
  (`/v1/auth/register` y `/v1/auth/token`). El backend emite sus propios JWT HS256 (access de
  7 días y refresh de 30, ADR-015), con revocación en Redis por `jti`, por familia (`sid`) y
  por usuario (`revoke_user`, que se usa solo al borrar la cuenta). La web guarda los tokens
  en `sessionStorage`; no usa next-auth ni un backend-for-frontend.
- **Recuperar la contraseña.** No hay forma de hacerlo. No hay infraestructura de mail, y
  no se va a montar para la entrega.

Hay restricciones que vienen de antes:

- Sin SDKs ni dependencias nuevas. PyJWT 2.x con `cryptography` ya verifica RS256, `httpx`
  ya está y Redis 7 tiene `GETDEL` y Lua.
- Regla #5: nada de Supabase Auth ni de un proveedor de identidad como autorización
  primaria. Quien autoriza sigue siendo FastAPI con sus JWT.
- El registro por mail no verifica que el mail sea de quien se registra: cualquiera puede
  crear una cuenta con un mail ajeno.
- `revoke_user` es una marca absoluta: mientras dura, el usuario no puede autenticarse. Sirve
  para una cuenta borrada, no para cortar las sesiones de una cuenta que sigue viva.
- La revocación en Redis falla abierto y las escrituras del `TokenStore` se tragan los
  errores. `/auth/refresh` ya lee la fila del usuario (rama 0-bis), así que puede comparar
  algo contra la base sin sumar lecturas.
- `apps/admin` entra solo con mail y contraseña.
- El panel de admin ya escribe en un caso: los códigos de invitación (ADR-017, con rastro
  en `admin_audit`). ADR-017 dice además que el admin no ve el mail de los usuarios.

## Decisión

### D1 — Google por ID token, verificado en el backend

El front usa Google Identity Services (el botón «Continuar con Google»). Google le devuelve
un ID token (un JWT firmado por Google) y el front lo manda a `POST /v1/auth/google`
(`{credential}`). El backend lo verifica y responde con el `TokenOut` del login más
`account_linked: bool` (D2).

- **No hay client secret.** Se usa el flujo de ID token, no el de código de autorización:
  el único dato de configuración es el Client ID, que es público.
- **Verificador propio**, en `app/core/google_id_token.py`, separado de la verificación de
  los JWT de Ynara (que es HS256 con el secret):
  - `algorithms=["RS256"]` fijo en el código, nunca leído del header;
  - el header tiene que traer un `kid` que esté entre las claves de Google;
  - claims obligatorios: `exp`, `iat`, `iss`, `aud` y `sub`;
  - `aud` igual a `GOOGLE_CLIENT_ID`, e `iss` igual a `accounts.google.com` o a
    `https://accounts.google.com`;
  - 60 segundos de margen de reloj;
  - `email` presente y `email_verified is True` (el booleano, no el string).
- **Un solo uso.** Cada ID token se acepta una vez: su `jti` se marca en Redis con `SET NX`
  hasta su `exp`. Si Redis no responde, el ingreso con Google da 503: un token que no se
  puede marcar no se acepta.
- **Claves de Google** (`https://www.googleapis.com/oauth2/v3/certs`):
  - se bajan con un cliente `httpx` async propio del módulo, con timeout de 5 segundos;
  - se cachean según el `Cache-Control` de la respuesta, con un lock para que dos pedidos
    no las bajen a la vez;
  - ante un `kid` desconocido se vuelven a bajar, como mucho una vez por minuto;
  - si la bajada falla, se siguen usando las cacheadas. El 503 es solo cuando no hay ninguna
    clave que sirva.
- **Errores.** Un token inválido da un 401 uniforme.
- **Rate-limit** por IP, como el register.
- **Configuración.** `GOOGLE_CLIENT_ID` en el backend y `NEXT_PUBLIC_GOOGLE_CLIENT_ID` en la
  web. Sin la variable, el endpoint responde 404 y la web no muestra el botón.
- **Invitación.** Google entra sin código aunque `AUTH_INVITE_REQUIRED` esté prendido.

### D2 — La identidad de Google es el `sub`; se une solo un mail del que Google responde

La tabla `users` suma `google_sub` (`String(255)`, único, nullable) y `session_epoch` (D5),
en una sola migración. No es una tabla sagrada.

Google responde por un mail solo en dos casos: termina en `@gmail.com` o en `@googlemail.com`,
o `email_verified` es true y el token trae `hd` (una cuenta de Google Workspace). Para
cualquier otro mail, Google puede decir que está verificado aunque ya no sea de esa persona.

`/v1/auth/google` resuelve en este orden:

1. **Hay un usuario con ese `google_sub`:** entra.
2. **Hay un usuario con ese mail** (normalizado igual que en el register):
   - si ya tiene **otro** `google_sub`, 409, sin pisar nada;
   - si es admin (`is_admin` o `ADMIN_BOOTSTRAP_IDS`), 409. Un admin entra al panel solo con
     contraseña, y unirlo lo dejaría afuera;
   - si Google **no** responde por el mail, 409 con el código `google_link_requires_password`
     («Ya tenés una cuenta con este mail: entrá con tu contraseña»);
   - si no, **se unen**. En la misma transacción:
     - se guarda el `google_sub`;
     - **se anula la contraseña** (`password_hash = NULL`);
     - **se cortan todas las sesiones anteriores** (D5);
     - se borran los `device_tokens` de la cuenta;
     - se borra el código de recuperación pendiente, si hay uno (D4).

     La respuesta lleva `account_linked: true`, para que la web explique que desde ahora se
     entra con Google.
3. **No hay ninguno:** se crea la cuenta con el mail y el `google_sub`, sin contraseña.

Si dos primeros ingresos llegan juntos y chocan con el `unique` de `email` o de `google_sub`,
se atrapa el `IntegrityError`, se vuelve a buscar y se sigue por el paso que corresponda.

La unión anula la contraseña porque el registro por mail no verifica el mail. Si alguien
registró antes una cuenta con el mail de otra persona y esa persona entra con Google, quien
la registró pierde el acceso: su contraseña deja de existir y sus sesiones y dispositivos se
cortan. Lo que haya cargado en esa cuenta queda, memoria incluida, y el asistente la va a
leer. Es un riesgo aceptado para el alcance de la entrega.

El mail de Ynara no se actualiza si cambia el de Google: la cuenta queda atada al `sub`.

Una cuenta sin contraseña que intenta entrar por `/v1/auth/token` recibe el mismo 401 que
una contraseña incorrecta.

### D3 — `UserOut.has_password` y `UserOut.has_google`

`UserOut` suma `has_password: bool` y `has_google: bool`, con su espejo en Zod. La web los
usa para decidir cómo se confirma el borrado de la cuenta (D6) y qué opciones mostrar. Una
cuenta efímera no tiene ninguna de las dos.

### D4 — Recuperar la contraseña con un código de un solo uso que genera el admin

No hay mail. La persona le pide a Mateo que le restablezca la contraseña, Mateo genera un
código desde el admin y se lo pasa por WhatsApp o en persona.

**Procedimiento de identidad.** Mateo manda el código solo a un contacto que ya conoce como
dueño de ese mail. Un pedido de alguien desconocido no recibe código.

- **Generar:** `POST /v1/admin/users/password-reset-codes` (`{email}`), con `CurrentAdmin`.
  - Responde 404 si no hay cuenta con ese mail y 409 si la cuenta tiene `google_sub` o es
    admin. Una cuenta de Google que quiere contraseña la pone desde la app, con la sesión
    iniciada, no con un código.
  - Devuelve el código una sola vez. Es aleatorio y largo: 20 caracteres de un alfabeto sin
    ambiguos (unos 100 bits), en grupos para dictarlo.
  - En Redis se guarda solo su SHA-256 y un contador de intentos, bajo una clave derivada del
    id del usuario, con un TTL de 24 horas. Generar otro código reemplaza al anterior.
  - En `admin_audit` queda `target_type='user'` y `target_id` con el id del usuario: qué
    admin generó un código y para quién. Nunca el código ni el mail.
- **Usar:** `POST /v1/auth/password/reset` (`{email, code, new_password}`).
  - La contraseña nueva se valida antes de tocar el código, con las mismas reglas que el
    register.
  - Un script Lua compara el hash y borra el código solo si coincide. Si no coincide, suma un
    intento, y al quinto borra el código. Así, un intento errado no quema el código de otra
    persona y dos pedidos juntos no lo usan dos veces.
  - Mail desconocido, código incorrecto y código vencido dan el mismo 400.
  - Rate-limit por IP y por el hash del mail, como el login.
  - Si sale bien:
    - se guarda la contraseña nueva;
    - se cortan todas las sesiones (D5);
    - se limpia el bloqueo del login para ese mail.

    La persona después entra con el login normal.
- **Falla cerrado.** Sin Redis no se generan ni se aceptan códigos (503).

**Enmienda a ADR-017.** Es la segunda escritura del panel, después de los códigos de
invitación, y cambia lo que el admin ve: escribe un mail y se entera de si tiene cuenta.
Con el código, quien lo recibe entra a la cuenta, así que es un poder de suplantación. Se
acepta porque el admin es Mateo y la alternativa es no tener recuperación. Lo acotan el
procedimiento de identidad, el `admin_audit` y la prohibición de usarlo con cuentas de
Google y de admin.

### D5 — Cortar las sesiones de una cuenta viva: una época de sesión

Unir cuentas (D2) y restablecer la contraseña (D4) cortan todas las sesiones anteriores sin
bloquear la cuenta. `revoke_user` no sirve para eso, y un corte por tiempo tampoco: el `iat`
está en segundos, así que un token del mismo segundo sobrevive o se muere el recién emitido.
Se usa una **época de sesión**:

- `users.session_epoch INT NOT NULL DEFAULT 0`. El access y el refresh llevan la época en el
  claim `sep`, y un token sin el claim cuenta como época 0.
- Unir y restablecer suben la época en la misma transacción que el resto del cambio.
- **Refresh.** `/auth/refresh` compara el `sep` con la fila que ya lee en la rama 0-bis, y
  los tokens nuevos salen con la época de la fila. Un refresh que ya pasó los chequeos
  cuando sube la época emite tokens con la época vieja, que se mueren en la rotación
  siguiente.
- **Access.** `get_current_claims` no lee la base: compara contra una copia de la época en
  Redis (`auth:user_epoch:{sub}`), leída en el mismo `MGET` que `auth_status`, que pasa a
  devolver también ese valor.
- **Escribir la copia falla cerrado; leerla falla abierto.** Si no se puede escribir la
  época en Redis, la unión o el restablecimiento se cancelan (503). Si Redis está caído
  cuando se lee, el access vale hasta su `exp` (hasta 7 días), como ya pasa con el logout.
  Redis guarda a disco cada 60 segundos, así que una caída justo después de escribir puede
  perder la copia: el refresh igual se corta, porque compara contra la base.

`revoke_user` sigue sirviendo solo para el borrado de cuenta.

**Cambios en el `TokenStore`.** Los métodos nuevos que fallan cerrado (marcar el `jti` de
Google, el código de recuperación, escribir la época) levantan una excepción en vez de
tragarla. `auth_status` devuelve también la época. `InMemoryTokenStore` los refleja. Hay que
actualizar las aserciones de `auth_status` en `tests/core/test_token_store.py` y en los tests
que lo usan.

### D6 — Borrar una cuenta sin contraseña se confirma volviendo a entrar con Google

`DELETE /v1/users/me` hoy pide la contraseña actual (`AccountDeleteRequest` con `password`).
Pasa a llevar exactamente uno de `password` o `google_credential`.

Para una cuenta sin contraseña, la confirmación con Google es así:

1. La web pide un desafío: `POST /v1/users/me/delete-challenge` devuelve un `nonce` aleatorio
   que se guarda en Redis por 5 minutos.
2. La web abre Google con ese `nonce`, y Google lo devuelve dentro del ID token nuevo.
3. `DELETE /v1/users/me` con `{google_credential}` verifica el token igual que en D1 y
   comprueba que el `sub` sea el `google_sub` de la cuenta. Además consume el `nonce` una
   sola vez.

Así no alcanza con un ID token del login de hace un rato. Sin Redis, o sin claves de Google,
la respuesta es 503, no 403.

Una cuenta con contraseña sigue confirmando con la contraseña.

### D7 — CSP de la web para Google Identity Services

`buildSecurityHeaders` (`apps/web/src/lib/securityHeaders.ts`) recibe el Client ID como
opción desde `next.config.ts` y, si está, suma los orígenes que pide Google, y solo esos:

- `script-src https://accounts.google.com/gsi/client`
- `frame-src https://accounts.google.com/gsi/`
- `connect-src https://accounts.google.com/gsi/`
- `style-src https://accounts.google.com/gsi/style`

Sin el Client ID, la CSP queda como hoy. Hoy no hay header `Cross-Origin-Opener-Policy`. Si
algún día se pone, tiene que ser `same-origin-allow-popups`: `same-origin` rompe la ventana
de Google cuando el navegador no usa FedCM.

### D8 — Dónde vive y qué no cambia

- **Dónde vive.** ADR-011 D5 nombra los proveedores OAuth y la recuperación de contraseña
  como motivo para revisar dónde vive auth. La respuesta es que sigue siendo un dominio
  ordinario:
  - el verificador de Google y su caché de claves van a `app/core/google_id_token.py`, como
    infraestructura compartida (igual que `token_store`);
  - la lógica de unión y de códigos va a `app/services/auth.py` y
    `app/services/password_reset.py`.
- **RS256.** ADR-015 fija HS256 para los JWT de Ynara, y eso no cambia. RS256 se usa solo
  para verificar los ID tokens de Google.
- **Autorización.** FastAPI sigue siendo quien autoriza, con sus propios JWT. Google solo
  prueba la identidad en el momento de entrar (regla #5).
- **Privacidad.** Ningún contenido de usuario va a Google (regla 4a). Google se entera de que
  la persona entra a Ynara, y el backend solo baja claves públicas.
- **Mobile.** La app nativa (`apps/mobile`) no se distribuye y queda fuera.

## Consecuencias

### Positivas

- Se entra con un toque, sin inventar una contraseña. Es lo que pide compartir Ynara con
  gente conocida.
- Olvidarse la contraseña tiene salida sin montar mail.
- No suma dependencias ni secretos: el Client ID es público.
- Unir cuentas por mail no deja a nadie con dos cuentas, y cierra la toma de una cuenta
  registrada de antemano con un mail ajeno.
- La época de sesión deja cortar las sesiones de una cuenta viva, cosa que hoy no se puede.

### Negativas

- Recuperar la contraseña depende de que Mateo esté disponible y de que reconozca a quien se
  lo pide. Para la escala de la entrega alcanza; con más usuarios hace falta mail.
- Con Redis caído, un access viejo dura hasta su `exp` (hasta 7 días) aunque se haya cortado
  la sesión. El refresh se corta igual.
- Con Redis caído no se puede entrar con Google ni recuperar la contraseña.
- Lo que alguien haya cargado en una cuenta registrada con un mail ajeno, memoria incluida,
  queda en la cuenta después de unirla.
- Una cuenta con un mail que no es de Gmail ni de Workspace no se une con Google: sigue
  entrando con contraseña.
- Google entra sin código, así que `AUTH_INVITE_REQUIRED` deja de frenar el gasto de
  inferencia si alguna vez se prende. El único freno es el rate-limit.
- Mateo tiene que crear el cliente OAuth en Google Cloud y publicar la pantalla de
  consentimiento: en modo de prueba solo entran los usuarios que estén en la lista.

## Alternativas descartadas

- **next-auth (Auth.js) con el proveedor de Google.** Pide client secret, sesión del lado del
  servidor de Next y un puente con los JWT del backend. La web ya no usa next-auth.
- **Flujo de código de autorización en el backend.** Pide client secret y redirect; el ID
  token alcanza para probar la identidad.
- **La librería `google-auth`.** Es una dependencia nueva para lo que PyJWT ya hace.
- **Recuperar la contraseña por mail.** No hay infraestructura de mail y no se va a montar
  para la entrega.
- **Usar `revoke_user` para cortar sesiones.** Bloquea la cuenta entera hasta que vence la
  marca.
- **Un corte por tiempo en Redis.** El `iat` en segundos deja un token del mismo segundo vivo
  o mata el recién emitido, y con Redis caído el refresh rota para siempre.
- **Unir por cualquier mail con `email_verified`.** Google no responde por los mails que no
  son suyos, y unir por uno de esos le da a otra persona la cuenta entera.

## Implementación

Va en PRs separados, después de aceptar este ADR:

1. Migración de `users.google_sub` y `users.session_epoch`.
2. Época de sesión (D5) y los cambios del `TokenStore`.
3. `POST /v1/auth/google`, `has_password` y `has_google`, con su espejo en Zod.
4. Botón de Google en la web y la CSP.
5. Borrado de cuenta con Google.
6. Códigos de recuperación en el backend.
7. Pantalla del admin para generar el código y pantalla de la web para usarlo.

Cada PR actualiza `apps/backend/docs/ENDPOINTS.md` y `MODELS.md` cuando corresponde.

## Links

- [ADR-005](./ADR-005-supabase-mvp-postgres-selfhosted-v2.md): Supabase solo como Postgres.
- [ADR-011](./ADR-011-auth-layering-criterion.md): auth como dominio ordinario.
- [ADR-015](./ADR-015-auth-deps-pyjwt-bcrypt.md): PyJWT y bcrypt.
- [ADR-017](./ADR-017-admin-app-observabilidad-control-plane.md): el panel de admin y
  `admin_audit`.
- [Verificar el ID token de Google](https://developers.google.com/identity/gsi/web/guides/verify-google-id-token).
