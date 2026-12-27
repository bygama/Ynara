# ADR-043: Planes y cobro con Mercado Pago, hecho pero apagado

## Estado

Propuesto (2026-12-16). Decisiones del dueño del producto del 16/12: Premium es solo más
uso y se cobra con Mercado Pago. El precio era $6.900 por mes y pasó a $8.500 el 27/12, antes
de prender el cobro. Cambiarlo con suscripciones vivas las deja sin reconocer: el webhook
compara el monto con el precio vigente. El cobro queda construido y
**apagado** (`BILLING_ENABLED=false`) hasta cerrar lo que falta (abajo). Endurecido el mismo
día tras una revisión de seguridad (D3, D5, D7 y D9).

Encara M-23, M-24 y M-25 de la
[auditoría de producto](../../planning/AUDITORIA-PRODUCTO-MERCADO-2026-11.md).

## Fecha

2026-12-16

## Contexto

Ynara no tenía planes: cualquier cuenta usaba lo mismo, con los topes diarios de chat
(`CHAT_DAILY_*`) y de voz (`VOICE_DAILY_*`) como única protección del gasto. El paywall de la
web era una maqueta. Para cobrar hace falta un plan en el modelo, topes por plan, un
proveedor de pago y una forma de dar de baja.

Lo que condiciona la elección:

- **El público es argentino y paga en pesos.** Mercado Pago es el medio que la mayoría ya
  tiene (cuenta, tarjetas guardadas, dinero en cuenta) y cobra suscripciones en ARS sin que
  Ynara toque datos de tarjeta. Las alternativas internacionales (Stripe y similares) no
  están pensadas para cobrar en pesos a un público local; a confirmar si se reconsidera.
- **Regla 4a.** A un tercero va lo mínimo. Mercado Pago necesita el mail del pagador y el
  monto; no necesita saber quién es la persona en Ynara.
- **Lo que no está confirmado en la documentación de Mercado Pago** (ver D5 y D6): la
  firma del webhook y la configuración del webhook para Suscripciones.

## Decisión

### D1. Premium es solo más uso

Las funciones son las mismas para todos. Premium sube los topes diarios:

| Tope | Gratuita (setting de siempre) | Premium |
|---|---|---|
| Tokens del chat | `CHAT_DAILY_TOKEN_LIMIT` | `PREMIUM_CHAT_DAILY_TOKEN_LIMIT` (600000) |
| Plata del chat | `CHAT_DAILY_COST_LIMIT_USD` | `PREMIUM_CHAT_DAILY_COST_LIMIT_USD` (6.0) |
| Audio transcripto | `VOICE_DAILY_AUDIO_SECONDS` | `PREMIUM_VOICE_DAILY_AUDIO_SECONDS` (5400) |
| Caracteres hablados | `VOICE_DAILY_SPEECH_CHARS` | `PREMIUM_VOICE_DAILY_SPEECH_CHARS` (60000) |

Cada tope de Premium es al menos el de la gratuita: uno configurado menor no arranca; uno
con su default se sube al de la gratuita. `app/services/plans.py` resuelve el plan
(`effective_plan(premium_until, now)`) y sus topes (`plan_limits`), y chat y voz los usan.
Los topes de Premium valen también con el cobro apagado.

**Invariante:** con el cobro apagado y sin Premium otorgado, todo funciona exactamente como
antes: los mismos topes y las mismas respuestas, nadie nuevo se suscribe y, sin
credenciales, ninguna llamada a Mercado Pago (con credenciales, las suscripciones que ya
existían se siguen mirando y se pueden dar de baja, D7). Lo prueban
`tests/services/test_plans.py`, `tests/api/test_billing.py` y los tests de chat y voz.

### D2. El plan es una fecha, no un estado

`users.premium_until` (nullable): la cuenta es Premium mientras `premium_until > now()`. Un
cobro confirmado la extiende (D5) y el admin la puede poner o sacar (`PATCH /v1/admin/users/plan`, con
`admin_audit` y sin el mail). Así no hay un estado que sincronizar: una baja no corta el
período pagado y un webhook perdido no deja a nadie sin Premium hasta el próximo cobro.

La tabla `subscriptions` guarda la suscripción con Mercado Pago: `id` (que es también el
`external_reference`), `user_id`, `provider`, `provider_id` (el id del preapproval, único),
`status` (`pending`, `authorized`, `paused`, `cancelled`), `next_payment_date` y
`cancelled_at`. Sin mail, sin monto y sin datos de tarjeta.

### D3. Suscripción sin plan, con checkout alojado

`POST /v1/billing/checkout` crea un preapproval **sin plan** (`POST /preapproval` sin
`preapproval_plan_id`) con `status: "pending"`, `reason` «Ynara Premium»,
`auto_recurring { frequency: 1, frequency_type: "months", transaction_amount: 8500,
currency_id: "ARS" }`, `back_url` a `/tu?plan=vuelta` y `external_reference` =
`subscriptions.id`. Mercado Pago devuelve un `init_point`: la web redirige ahí y la persona
paga en el checkout de Mercado Pago. Ynara nunca ve la tarjeta.

La suscripción **con plan** exige un `card_token_id` (la tarjeta tokenizada en el front con
el SDK de Mercado Pago), o sea un formulario de tarjeta propio: más superficie y más
cumplimiento. Por eso se usa la variante sin plan.

**`payer_email` es obligatorio** y tiene que ser el mail de la cuenta de Mercado Pago que va
a pagar: si no coincide, Mercado Pago rechaza el pago. Por eso el checkout acepta un
`payer_email` distinto del de la cuenta de Ynara (por default usa el de la cuenta).

Un checkout a la vez por persona (marca en Redis de 60 s; otro en curso → 409
`checkout_in_progress`). Antes de tocar una suscripción viva, el checkout la **re-pide a
Mercado Pago y la aplica**: si quedó `authorized` (se pagó en otra pestaña), 409
`subscription_active` y no la da de baja. Una `pending` de los últimos 2 minutos se reusa
(doble toque); recién después de eso, las demás vivas se dan de baja y se crea otra.

### D4. Qué recibe Mercado Pago (regla 4a)

El mail del pagador, el monto, el motivo «Ynara Premium», la URL de vuelta y un
`external_reference` opaco (el id de la fila de `subscriptions`, nunca el `user_id`). Nada
de contenido de la persona. El mail no se guarda en Ynara. En los logs van solo ids opacos,
códigos de error y `type(exc).__name__`. Mercado Pago es el responsable del pago y de la
tarjeta; la política de privacidad (`/privacidad`) tiene que nombrarlo antes de prenderlo.

### D5. El webhook se verifica, y Premium sale solo de un cobro confirmado

`POST /v1/billing/webhooks/mercadopago` verifica la firma: header `x-signature` (`ts=…,v1=…`),
`x-request-id` y `data.id` del query string; manifiesto
`id:{data.id en minúsculas};request-id:{x-request-id};ts:{ts};` (las partes que faltan se
omiten), HMAC-SHA256 en hex con `MP_WEBHOOK_SECRET`, comparado en tiempo constante. Además,
el `ts` tiene que estar a menos de 300 s de ahora (se acepta en segundos o en milisegundos:
más de 10¹¹ se lee como milisegundos). Sin firma válida, o con un `ts` viejo, responde 401.

**Ese formato sale de una fuente secundaria** (guías y SDKs de la comunidad), no de la
documentación oficial de Suscripciones, que no lo detalla. Los vectores de los tests son
propios. Hay que confirmarlo en el sandbox antes de prenderlo, incluida la unidad del `ts`:
si el manifiesto difiere, todos los webhooks darán 401 y el cobro seguirá entrando por D6.

Antes de la firma, un rate-limit por IP (120 por minuto, la IP real detrás del proxy de
confianza). Después, cada `x-request-id` se procesa una sola vez (`SET NX` en Redis, 10
minutos): uno repetido es un 200 sin llamadas. Si Redis no responde se sigue igual (la
re-consulta es idempotente), y si Mercado Pago no responde se libera la marca para que su
reintento se procese.

Con firma válida, el cuerpo no se usa: se re-pide el recurso a la API
(`GET /preapproval/{id}`, o `GET /authorized_payments/{id}` y de ahí su `preapproval_id` y el
estado de su pago), se mapea por `external_reference` y se aplica con `apply_preapproval`, el
único lugar que aplica un preapproval (también lo usan `/sync`, el checkout y la
reconciliación). Antes de aplicar se valida que el preapproval sea **del plan propio**:
monto igual a `BILLING_PREMIUM_PRICE_ARS`, `ARS`, cada 1 mes; si no, se ignora. El
`collector_id`/`application_id` propio no se conoce sin otra llamada (`GET /users/me`), así
que no se valida: lo cubren el `external_reference` (un uuid de una fila propia) y el
access token, que solo ve los preapprovals de la cuenta. Una fila `cancelled` sin
`provider_id` (un alta que falló) nunca se enlaza.

**Premium sale solo de un cobro confirmado.** `authorized` dice que la persona autorizó el
débito, no que se cobró: extender hasta `next_payment_date` regalaba un mes repitiendo
checkout, sync y baja. Cuenta como cobro confirmado:

- un pago autorizado (`GET /authorized_payments/{id}`) cuyo `payment.status` es `approved`,
  con fecha `debit_date` (o `date_created`);
- o, en el preapproval, `summarized.charged_quantity ≥ 1` con un `summarized.last_charged_date`.

Con un cobro: `premium_until = max(premium_until, min(cobro + 31 días, ahora + 62 días) +
BILLING_GRACE_DAYS)`. Sin cobro, al pasar a `authorized` se da como mucho la gracia desde
ahora (`ahora + BILLING_GRACE_DAYS`, 3 días), y solo si la persona no tuvo otra
suscripción creada en los últimos 31 días: lo que tarda en llegar el primer cobro, sin que
repetir checkout y baja cada pocos días la renueve. Un checkout reintentado pierde esa
gracia; el Premium llega con el cobro. Nunca se extiende hasta `next_payment_date`. Toda fecha que llega de
Mercado Pago (`next_payment_date`, `last_charged_date`, `debit_date`) fuera de
`[ahora − 31 días, ahora + 62 días]` se ignora, y una fecha rara nunca da un 500.
**Los campos de `summarized` y del pago autorizado (nombres y formas) están a confirmar en
el sandbox**; se parsean a la defensiva (lo raro cuenta como
ausente, o sea, sin cobro).

`premium_until` nunca se acorta (`GREATEST` en el UPDATE). `cancelled` es terminal y no
revive. Un cobro confirmado extiende aunque la suscripción ya esté dada de baja (se pagó).

**Sin transacciones abiertas durante la HTTP.** Cada flujo lee las filas y cierra la
transacción, le pide a Mercado Pago, y recién después aplica en una transacción corta con
`FOR UPDATE` (re-leyendo la fila con `populate_existing`). Los locks se toman siempre en el
mismo orden (las suscripciones por id y después el usuario), así sync y webhook no se
traban entre sí.

### D6. No depender del webhook

La documentación es ambigua sobre cómo se configura el webhook para Suscripciones: el panel
de notificaciones de la aplicación dice que no aplica a Suscripciones, y otras páginas
indican configurarlo ahí o mandar `notification_url`. Por eso hay dos caminos más:

- `POST /v1/billing/sync`: la web lo llama a la vuelta del checkout y re-pide las
  suscripciones vivas de la persona.
- `workflows.reconcile_subscriptions`: Celery beat diario que re-pide cada suscripción viva
  y la aplica. Un cobro mensual se refleja a más tardar al día siguiente, dentro de los 3
  días de gracia.

### D7. Estados, baja y el cobro apagado

Según Mercado Pago: una `pending` que nadie paga se cancela sola a los 3 meses; una
`paused` se cancela a los 90 días; `cancelled` es terminal. `POST /v1/billing/cancel` da de
baja todas las suscripciones vivas (`PUT /preapproval/{id}` con `{"status": "cancelled"}`)
y no toca `premium_until`: el período pagado sigue.

**`BILLING_ENABLED` decide solo las altas** (el checkout). Con las credenciales cargadas, la
baja, `/sync`, el webhook y la reconciliación siguen andando aunque el cobro esté apagado:
apagarlo no puede dejar a nadie pagando sin poder darse de baja. Sin credenciales, todo da
404 y nadie le habla a Mercado Pago. La invariante de D1 sigue: con el cobro apagado nadie
llega a Premium salvo por el admin o por una suscripción que ya existía y sigue cobrada.
Por eso **no se sacan las credenciales mientras haya suscripciones vivas**.

**Borrar la cuenta da de baja en Mercado Pago.** `DELETE /v1/users/me` cancela allá las
suscripciones `pending`, `authorized` y `paused` antes de borrar (como se revoca Google), con
o sin `BILLING_ENABLED`. Si Mercado Pago falla, o hay una viva y no hay credenciales, 503 y
no se borra nada: un cobro que sigue es peor que un borrado que hay que reintentar.

**Regla del consumidor:** la Res. 316/2018 de la Secretaría de Comercio exige que la baja de
un servicio contratado en línea sea visible y tan simple como el alta: «Vos» tiene que
mostrar el botón de baja, sin pasos de retención, y la baja no tiene rate-limit. El **botón de arrepentimiento** (Ley 24.240
art. 34 y Res. 424/2020: revocar dentro de los 10 días) queda **pendiente**: hay que
decidirlo e implementarlo antes de prender el cobro.

### D8. Sandbox

Suscripciones no entrega credenciales de prueba propias. Para probar:

- Dos cuentas de prueba del mismo país (Argentina): una vendedora y una compradora,
  creadas desde *Tus integraciones → Cuentas de prueba*.
- El `MP_ACCESS_TOKEN` es el **de la cuenta de prueba vendedora** (a confirmar en el
  sandbox cuál de sus credenciales acepta Suscripciones).
- El `payer_email` es el de la cuenta de prueba compradora, y se paga logueado con ella.
- Tarjetas de prueba de Mercado Pago con titular `APRO` (pago aprobado).
- La cuenta vendedora necesita la verificación de datos aprobada, o el checkout falla.

### D9. Configuración de production

En production, `MP_API_BASE_URL` tiene que ser exactamente `https://api.mercadopago.com` (el
access token no viaja a otro host) y, con el cobro prendido, `WEB_APP_URL` tiene que ser
https y no local (ni `localhost` ni una IP de loopback o privada). El `init_point` que
devuelve Mercado Pago se acepta solo https y en `mercadopago.com`, `mercadopago.com.ar` o
`mercadolibre.com` (y sus subdominios, el sandbox incluido); si no, el checkout falla.

El panel del admin (`PATCH /v1/admin/users/plan`) tiene rate-limit por admin y registra en
`admin_audit` también los intentos sobre un mail sin cuenta (`user.plan.not_found`, sin el
mail).

### D10. Afuera

- Mobile: las apps de las tiendas exigen el cobro in-app para contenido digital; el cobro
  queda solo en la web.
- Facturación (factura electrónica de AFIP/ARCA).
- La landing.
- Prenderlo en production.

## Consecuencias

- El cobro está construido, con tests unitarios y de integración contra Mercado Pago
  simulado (`httpx.MockTransport`), y apagado. Con `BILLING_ENABLED=false` el sistema se
  comporta como antes.
- El admin puede dar Premium a mano desde ya (pruebas, cortesías), con auditoría.
- Riesgo acotado: `authorized` sin cobro confirmado da como mucho los días de gracia, y no
  se renuevan con otra suscripción dentro de los 31 días (una persona puede obtener 3 días
  sin cobrar, cada 31 días, si autoriza y da de baja antes del primer débito). Si en el sandbox `summarized` o el pago autorizado no vienen como se
  espera, Premium no llega por cobro (solo por el admin): falla del lado seguro.
- Los campos que se leen de la respuesta (`init_point`, `next_payment_date`,
  `external_reference`, `auto_recurring`, `summarized`, el pago autorizado) se parsean a la
  defensiva: lo raro se trata como ausente. Falta confirmarlos en el sandbox.
- `MP_WEBHOOK_SECRET` llega también al worker y al beat: el compose comparte las variables
  con un anchor (`&backend-env`) y `Settings` exige el secreto en production con el cobro
  prendido en los tres procesos. Sacarlo de ahí pide relajar esa validación por proceso; no
  vale la complejidad mientras sea el mismo host.
- El export de la cuenta no incluye `subscriptions` (no tiene contenido de la persona); si
  hace falta, va en otro cambio.

**Lo que falta para prenderlo:**

1. Credenciales: `MP_ACCESS_TOKEN` y `MP_WEBHOOK_SECRET` de la aplicación de Mercado Pago, y
   `WEB_APP_URL` https. En production, `BILLING_ENABLED=true` sin ellas no arranca.
   Una vez cargadas, no se sacan mientras haya suscripciones vivas (D7).
2. Cuentas de prueba (D8) y una pasada completa en el sandbox: alta, cobro, baja, la
   firma del webhook y la unidad de su `ts`, y los campos de cobro (`summarized`, el pago
   autorizado) (D5).
3. La URL pública del webhook configurada en Mercado Pago
   (`/v1/billing/webhooks/mercadopago`).
4. La línea de Mercado Pago en `/privacidad` (D4).
5. El botón de arrepentimiento (D7).
