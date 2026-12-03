# ADR-034: Recuperar la contraseña por mail, con el SMTP de Gmail

## Estado

Aceptado

<!-- Aprobado por Mateo el 2026-12-03 en el PR #568. -->

Nota de implementación: el `argsrepr` de D2 no puede ser vacío. Con `""` Celery muestra
`repr(args)`, con el mail. La task se encola con un texto fijo (`('<oculto>',)`). Y el worker
nuevo se despliega antes de prender `MAIL_BACKEND=smtp` en la api: un worker que no conoce
la task loguea el mensaje entero, con el mail.

Enmienda [ADR-032](./ADR-032-ingreso-con-google-y-recuperacion.md) D4: el código de
recuperación ya no lo genera el admin, lo pide la persona y le llega por mail. Enmienda la
regla 4a de [`AGENTS.md`](../../../AGENTS.md): el proveedor de mail recibe la dirección y el
código del mail de recuperación.

## Fecha

2026-12-03

## Contexto

ADR-032 D4 resolvió la recuperación de la contraseña sin mail: la persona le pide a Mateo un
código, Mateo lo genera en el panel de admin y se lo pasa por WhatsApp o en persona. Se
descartó el mail porque no había infraestructura y no se iba a montar para la entrega. Ese
código todavía no se implementó.

Ynara se comparte con conocidos y profesores, y entrar tiene que ser fácil. Depender de que
Mateo esté disponible y reconozca a quien pide un código es la parte más frágil de D4. Además,
mandar el código al mail de la cuenta prueba mejor la identidad que reconocer a alguien por
WhatsApp: solo lo recibe quien controla ese mail.

Hay restricciones que vienen de antes:

- Sin dependencias nuevas. `smtplib` es de la librería estándar de Python.
- El backend corre en un VPS de Hostinger con Coolify (ADR-033), con un worker de Celery.
- Un servidor de mail propio en el VPS no es opción: los proveedores suelen bloquear el puerto
  25 de salida, y una IP nueva sin reputación termina en spam aunque tenga SPF, DKIM, DMARC y
  DNS inverso.
- Regla 4a: los datos de usuario no van a terceros, salvo a los proveedores de IA y solo para
  la inferencia. Mandar un mail le pasa la dirección al proveedor de mail.
- El registro por mail no verifica el mail (ADR-032), así que el mail de una cuenta puede no
  ser de quien la creó. Si le llega el código a quien sí es dueño de ese mail, es lo correcto.

## Decisión

### D1 — El mail sale por el SMTP de Gmail, desde el worker

- Una cuenta de Gmail dedicada a Ynara (no la personal de Mateo), con verificación en dos
  pasos y una contraseña de aplicación. Gmail manda con su propia reputación: el mail llega a
  la bandeja de entrada sin configurar DNS. El tope de unos 500 mails por día alcanza de
  sobra.
- `smtplib.SMTP` contra `smtp.gmail.com:587` con STARTTLS obligatorio y timeout. Sin SDK.
- El mail nunca se manda en el path de la request: bloquearía y el tiempo de respuesta
  diría si la cuenta existe. Lo manda una task de Celery.
- Config en `Settings`: `MAIL_BACKEND` (`off`, `fake` o `smtp`, default `off`), host, puerto,
  usuario, la contraseña de aplicación como `SecretStr` y el remitente. La credencial es un
  secreto en variables de entorno (regla #2). `fake` guarda los mails en memoria para los
  tests.
- El cliente SMTP vive en `app/services/mail.py`. No es un proveedor de IA, así que no va en
  `app/llm/clients/providers/`.

### D2 — Pedir el código: `POST /v1/auth/password/forgot`

- Body `{email}`. Responde siempre 202 con el mismo cuerpo, exista o no la cuenta. La request
  normaliza el mail y encola la task; no busca la cuenta.
- Rate-limit por IP y por el hash del mail: 3 pedidos por hora por mail y 10 por IP. Los
  contadores suben exista o no la cuenta. El límite por mail también evita llenarle la
  bandeja a alguien.
- Con `MAIL_BACKEND=off` responde 503. No dice nada de la cuenta.
- La task busca la cuenta y decide:
  - **Con contraseña y no admin:** genera el código, guarda su hash y manda el mail con el
    código.
  - **Sin contraseña y con Google:** manda un mail que dice que esa cuenta entra con Google.
    No genera código: una cuenta de Google que quiere contraseña la pone desde la app, con la
    sesión iniciada (ADR-032 D4).
  - **Admin, efímera o mail desconocido:** no manda nada.
- La task recibe el mail normalizado. Se encola con un `argsrepr` vacío para que el mail no
  aparezca en los logs ni en los eventos de Celery. El código se genera en el worker, así que
  nunca pasa por el broker en claro.

### D3 — El código

- 8 caracteres de un alfabeto de 31 sin ambiguos (sin `0`, `O`, `1`, `I` ni `L`), mostrados
  en dos grupos de 4. Al validarlo se ignoran mayúsculas, espacios y guiones.
- Vale 30 minutos, no 24 horas como en D4: el mail llega en segundos.
- En Redis se guarda solo su SHA-256 y un contador de intentos, bajo una clave derivada del
  id del usuario. Pedir otro código reemplaza al anterior y reinicia los intentos.
- **Cuentas:** un código acepta 5 intentos, y se pueden pedir 3 códigos por hora por mail.
  Eso son como mucho 15 intentos por hora, unos 131.400 por año, contra 31⁸ ≈ 8,5 × 10¹¹
  códigos posibles: la chance de acertar en un año es de alrededor de 1,5 × 10⁻⁷. El
  rate-limit del reset (D4) lo acota todavía más.
- Unir la cuenta con Google borra el código pendiente (ADR-032 D2).

### D4 — Usar el código: `POST /v1/auth/password/reset`

Igual que ADR-032 D4, con el código nuevo:

- Body `{email, code, new_password}`. La contraseña nueva se valida antes de tocar el código,
  con las reglas del register.
- Un script Lua compara el hash y borra el código solo si coincide; si no coincide suma un
  intento y al quinto lo borra.
- Mail desconocido, código incorrecto y código vencido dan el mismo 400.
- Rate-limit por IP y por el hash del mail, como el login.
- Si sale bien: guarda la contraseña nueva, corta todas las sesiones (ADR-032 D5) y limpia el
  bloqueo del login de ese mail desde esa IP. Después se entra con el login normal.
- Falla cerrado: sin Redis no se piden ni se aceptan códigos (503).

### D5 — Qué no se loguea

Ni el mail ni el código van a logs, Sentry, métricas ni eventos de Celery (regla 4a). Las
excepciones de `smtplib` pueden traer la dirección en su mensaje
(`SMTPRecipientsRefused`, por ejemplo): se loguea solo `type(exc).__name__` y el id del
usuario. El nivel de debug de `smtplib` queda apagado.

### D6 — La web

- «¿Te olvidaste la contraseña?» en el inicio de sesión lleva a pedir el código con el mail.
- Después, siempre el mismo mensaje: «Si hay una cuenta con ese mail, te mandamos un código».
- La misma pantalla pide el código y la contraseña nueva, y al terminar manda al inicio de
  sesión.
- El panel de admin ya no genera códigos: el paso 7 de ADR-032 queda solo con la pantalla de
  la web.

### D7 — Enmienda a la regla 4a

En la regla 4a de `AGENTS.md`, la excepción de terceros pasa a decir:

> salvo a los proveedores de IA aprobados en 4b y solo para la inferencia, y al proveedor de
> mail de [ADR-034](./docs/architecture/adrs/ADR-034-recuperar-la-contrasena-por-mail.md)
> solo la dirección y el código del mail de recuperación de la contraseña.

## Consecuencias

### Positivas

- Recuperar la contraseña no depende de que Mateo esté disponible.
- El código solo llega a quien controla el mail, que es mejor prueba que reconocer a alguien.
- Sin dependencias nuevas ni DNS que configurar.
- El panel de admin no suma un poder de suplantación (la enmienda de ADR-017 en ADR-032 D4 ya
  no hace falta).

### Negativas

- Google ve la dirección de quien pide el código y el contenido del mail.
- Si Google bloquea la cuenta de envío o revoca la contraseña de aplicación, la recuperación
  deja de andar hasta arreglarla. El 503 de `MAIL_BACKEND=off` no cubre ese caso: el pedido
  da 202 y el mail no sale. El worker lo registra como error.
- La cuenta de Gmail es una credencial más que cuidar.
- Con Redis caído no se puede recuperar la contraseña.
- Un mail de Gmail personal como remitente se ve menos profesional que uno del dominio de
  Ynara.

## Alternativas descartadas

- **Código generado por el admin (ADR-032 D4).** Depende de Mateo y de reconocer a quien lo
  pide.
- **Servidor de mail propio en el VPS.** Puerto 25 bloqueado y mails a spam.
- **Un proveedor de envío (Resend, Postmark, SES).** Pide una cuenta nueva, configurar el
  dominio (SPF y DKIM) y esperar el DNS. Es lo que conviene cuando haya más usuarios.
- **Un link con token en vez de un código.** El token viaja en la URL, puede quedar en el
  historial y en el `Referer`, y obliga a que el backend conozca la URL de la web.
- **Mandar el mail en la request.** Bloquea y el tiempo de respuesta revela si la cuenta
  existe.

## Implementación

Va en PRs separados, después de aceptar este ADR:

1. Backend: config del mail, `app/services/mail.py`, el código en el `TokenStore`, la task y
   los dos endpoints, con `ENDPOINTS.md`.
2. `.env.example` y las variables del worker y la api en el compose de Coolify.
3. Web: las pantallas de olvido y reset, con su espejo en Zod.

## Links

- [ADR-032](./ADR-032-ingreso-con-google-y-recuperacion.md): ingreso con Google y época de
  sesión.
- ADR-033: VPS con Coolify y Postgres propio (todavía en revisión).
- [Contraseñas de aplicación de Google](https://support.google.com/accounts/answer/185833).
