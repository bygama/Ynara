# ADR-042: Avisos por Web Push, cifrados de punta a punta

## Estado

Propuesto (2026-12-16). Pedido del dueño del producto para la entrega del 18/12.

Revierte la decisión del 2026-11-29 de no avisar
([auditoría de producto, M-41](../../planning/AUDITORIA-PRODUCTO-MERCADO-2026-11.md)). No
cambia [ADR-034](./ADR-034-recuperar-la-contrasena-por-mail.md): el proveedor de mail sigue
limitado a la recuperación de la contraseña.

## Fecha

2026-12-16

## Contexto

Ynara promete recordar a tiempo, pero hasta hoy ningún canal avisaba. El 29/11 se decidió no
sumar ninguno (ni Web Push, ni push móvil, ni correo): el notifier quedó como un noop y `sent`
pasó a querer decir «vencido». La consecuencia es que un recordatorio de las 15:00 solo se ve
si la persona abre Hoy. El dueño revierte esa decisión: un asistente que recuerda tiene que
poder avisar.

Lo que condiciona la elección del canal:

- **Regla 4a.** El contenido de la persona (el texto de un recordatorio, el título de un
  evento) no va a terceros, salvo los proveedores de IA para la inferencia y el mail de
  recuperación de ADR-034.
- **ADR-034** limita el proveedor de mail a la dirección y el código del mail de recuperación.
  Mandar recordatorios por mail le pasaría el contenido a ese proveedor.
- **La web es el cliente principal.** Mobile no está publicado en las tiendas (M-59 a M-63),
  y push móvil pide FCM/APNs con cuentas de desarrollador que no hay.
- **Sin dependencias nuevas** para el 18/12. El backend ya tiene `cryptography`, `pyjwt` y
  `httpx`.

## Decisión

### D1 — El canal es Web Push estándar, con VAPID

- La web suscribe el navegador con la API Push (`PushManager.subscribe`) y la clave pública
  VAPID del servidor, y manda la suscripción a `POST /v1/push/subscriptions`. Un service
  worker muestra el aviso.
- El backend manda cada aviso al endpoint de la suscripción (RFC 8030), firmado con VAPID
  (RFC 8292): un JWT ES256 con `aud` = `https://<host del endpoint>` (en minúsculas y sin
  puerto), `exp` a 12 h y `sub` = `VAPID_SUBJECT`. La firma y el cifrado se hacen con `cryptography` y `pyjwt` y el pedido con
  `httpx`, sin librerías de Web Push.
- Las claves VAPID son variables de entorno (`VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`,
  `VAPID_SUBJECT`) en base64url: la privada es un secreto (regla #2). Las tres juntas o
  ninguna; sin ellas los avisos están apagados y `GET /v1/push/config` da `public_key: null`.
  El servidor verifica al arrancar que la pública sale de la privada.

### D2 — El payload va cifrado de punta a punta

- Cada aviso se cifra con `aes128gcm` (RFC 8291): ECDH P-256 con una clave efímera por
  mensaje contra la clave pública del navegador (`p256dh`) y HKDF con el secreto de la
  suscripción (`auth`). Solo el navegador suscripto puede descifrarlo. Va en un solo registro
  y el cuerpo entero (encabezado de 86 bytes, texto, delimitador y tag) no pasa los 4096
  bytes que aceptan todos los servicios.
- El servicio de push del navegador (Google para Chrome y Edge en Android, Mozilla, Apple,
  Microsoft para Edge en Windows) **transporta** el aviso pero **no puede leerlo**: no es un
  tercero que recibe datos de la persona en el sentido de la regla 4a, como no lo es un
  proveedor de red que ve tráfico TLS. Por eso el texto del recordatorio puede ir en el aviso.
- Lo que el servicio de push sí ve: el endpoint (un id opaco que él mismo emitió), la hora y el
  tamaño del pedido, la clave pública VAPID, el `TTL`, la `Urgency` y el `Topic`. El `Topic`
  va hasheado (los primeros 24 bytes del SHA-256 del `tag`), así no ve ids de Ynara.

### D3 — Qué avisa

| Aviso | Cuándo | Título y cuerpo | Abre |
|---|---|---|---|
| Recordatorio | A su hora (despacho cada minuto) | El texto (hasta 80 caracteres, con «…») y «Recordatorio · 19:34», en hora local, con los botones «Hecho» y «En 10 minutos» | `/hoy` |
| Evento | 10 minutos antes (cada minuto, sobre los eventos que empiezan en los próximos 11 minutos) | El título y lo que falta de verdad: «En 10 minutos · 15:30», «En 1 minuto · 15:30» o «Ahora · 15:30», en hora local, con « · <lugar>» si el evento tiene uno | `/agenda` |
| Resumen de la mañana | Entre las 08:30 y las 10:00 locales, uno por día | «Tu día»: cuántos eventos y recordatorios hay hoy y la primera sugerencia de Hoy | `/hoy` |
| Prueba | Al pedirla desde «Vos» | «Así te van a llegar los avisos.» | `/tu` |

Actualización (2026-12-29): la anticipación del aviso de un evento (5, 10, 15, 30 o 60
minutos) y la hora del resumen las elige cada persona en Vos. La tabla describe los valores
de quien no las tocó: 10 minutos y 08:30, con hora y media de margen. El aviso de un evento
abre ese evento (`/agenda?evento=<id>`).

- Todo es determinístico, sin LLM.
- Cada tipo se apaga con una preferencia (`notify_reminders`, `notify_events`,
  `notify_daily`). Valen `true` mientras la persona no los apague.
- El resumen no se manda si el día no tiene eventos ni recordatorios: la sugerencia sola casi
  siempre existe y sería un aviso diario sin nada nuevo.
- La ventana del aviso de un evento arranca en el momento de la corrida: si la corrida de 10
  minutos antes se perdió, o el evento se creó con menos anticipación, avisa la corrida
  siguiente con los minutos que faltan.
- Los eventos de día completo no avisan.
- Un evento repetido avisa en cada repetición y cuenta en el resumen de cada día que cae. Los
  importados de Google llegan expandidos. Los de Ynara (`recurrence`) los expande el backend
  con `app/core/recurrence.py`, en el huso del evento. Si una regla no se puede evaluar (una
  por hora, o con `BYSETPOS`), avisa solo en su primera fecha.
- Las reglas las evalúa código propio, no `dateutil`: cualquiera puede guardar cualquier regla
  en un evento, y `dateutil` tarda segundos, o no termina, con una que no cae nunca. El worker
  es de todas las cuentas. Acá cada regla tiene un costo con techo, y por corrida se miran
  hasta 200 eventos repetidos de cada persona.
- El «una sola vez» del aviso de un evento y del resumen es una marca en Redis (`SET NX` con
  TTL), sin columnas nuevas. Sin Redis no se manda: mejor un aviso de menos que uno repetido
  cada minuto. Si el envío falla después de tomar la marca (una excepción, o solo errores
  pasajeros del servicio de push; en el resumen, también si falla armar la sugerencia), la
  marca se suelta y la corrida siguiente lo reintenta.

### D3b — Los botones del recordatorio («Hecho», «En 10 minutos»)

- El aviso de un recordatorio lleva `actions` (`done` y `snooze`) y un `action_token`. Los
  demás avisos no llevan botones.
- El token es un JWT HS256 firmado con una clave derivada de `JWT_SECRET` (HMAC con una
  etiqueta propia), con `aud="push-action"`, `sub` (la persona), `rid` (el recordatorio),
  `jti` y `exp` a 24 horas. Ni un access token sirve como token de acción ni al revés: la
  clave y el `aud` son distintos. Viaja solo dentro del payload cifrado y nunca se loguea;
  el `repr` del mensaje lo omite.
- El service worker lo manda con el botón a `POST /v1/push/actions`, **sin sesión**: al tocar
  un aviso puede no haber una sesión abierta en el navegador, y el token ya autoriza una sola
  acción sobre un solo recordatorio. Pasa por el CORS de siempre (lo llama el service worker
  desde el origen de la web) y tiene rate limit por IP.
- Es de un solo uso: el endpoint reclama el `jti` en Redis (`SET NX`, con TTL hasta el `exp`)
  antes de actuar. Un token reusado da 410; uno inválido o vencido, 401; un recordatorio que
  ya no existe, o que no es del dueño del token, 404. Sin Redis da 503: el uso único falla
  cerrado. Si aplicar el botón falla después de reclamar el `jti` (la DB), el `jti` se
  suelta y el mismo botón se puede volver a tocar.
- `done` cierra el recordatorio. `snooze` lo mueve a ahora + 10 minutos y lo vuelve a
  `pending`: el despacho lo avisa de nuevo, con un token nuevo y el mismo `tag`, así el aviso
  reemplaza al anterior.
- Un token robado de un aviso descifrado solo permite cerrar o posponer ese recordatorio, una
  vez, durante 24 horas.

### D4 — `sent` sigue queriendo decir «vencido y despachado»

- El despacho de recordatorios toma cada fila con `FOR UPDATE SKIP LOCKED` y la commitea
  apenas la despacha. Pasa a `sent` aunque la persona no tenga suscripciones, haya apagado los
  avisos o el envío falle.
- La única excepción es un envío en el que todas las suscripciones dieron un error pasajero
  (429, 5xx, red): queda `pending` y se reintenta el minuto siguiente.
- Un recordatorio vencido hace más de 30 minutos se marca `sent` sin avisar, así un worker
  caído no despierta a nadie con avisos viejos al volver.
- Mover un recordatorio `sent` a una hora futura (`PATCH /v1/reminders/{id}` o
  `reminder.update`) lo vuelve a `pending`, así la hora nueva avisa.
- Una suscripción que el servicio de push da por muerta (404, 410) se borra. Los otros
  errores no la borran: un 403 puede ser un cambio de claves VAPID.

### D4b — Recordatorios que se repiten (2026-12-19)

- Un recordatorio puede llevar `recurrence`: una sola `RRULE` diaria, semanal, mensual o
  anual. No admite `COUNT` ni nada más seguido que una vez por día. Se evalúa en la hora local
  de la persona, así «todos los días a las 9» sigue siendo a las 9 con horario de verano. Para
  eso la serie guarda la hora de reloj que se pidió (`recurrence_start`), y si la persona
  cambia de huso la próxima fecha pasa a esa hora en el huso nuevo (si ya pasó, queda como
  estaba).
- La serie es una sola fila, siempre `pending`, y su `remind_at` es la próxima fecha. Al
  despacharla, ese día queda en una fila propia (`series_id`), que es la del aviso y sus
  botones, y la serie pasa a la próxima fecha futura. «Hecho» y «En 10 minutos» tocan un solo
  día.
- Se descartó crear de antemano una fila por fecha: no tiene fin, y cambiar la hora obligaría
  a reescribirlas.
- El id de la fila de cada día sale de la serie y la fecha, así un reintento usa el mismo
  `tag` y los botones del primer aviso siguen sirviendo.
- Al cerrar un día se borran los de más de 7 días. Borrar la serie borra también sus días.
- Las tareas no se repiten ni avisan: si alguien pide un pendiente «todos los días», Ynara
  crea un recordatorio que se repite.

### D5 — El servidor solo manda a servicios de push conocidos

El endpoint lo elige el cliente y el servidor le manda un pedido. Para que no sea un SSRF
hacia la red interna del VPS, el backend acepta y usa solo endpoints https, sin puerto raro,
de una lista de hosts: `fcm.googleapis.com`, `android.googleapis.com`,
`updates.push.services.mozilla.com` y `*.push.services.mozilla.com`, `web.push.apple.com` y
`*.push.apple.com`, y `*.notify.windows.com`. Sin redirecciones y con timeouts por pedido. Un
navegador nuevo con otro servicio de push requiere sumar su host.

Las suscripciones web entran solo por `POST /v1/push/subscriptions`, con sus claves.
`POST /v1/devices` queda para los tokens de mobile: rechaza `platform=web`, y un token que ya
es una suscripción web, con un 422. Dos altas a la vez del mismo endpoint (el navegador
re-manda su suscripción en cada carga) no chocan: la segunda sigue como actualización.

### D6 — Ni mail ni push móvil por ahora

- **Mail:** no. ADR-034 limita el proveedor de mail a la recuperación de la contraseña, y un
  mail con el texto del recordatorio se lo pasaría en claro.
- **Push móvil (FCM/APNs):** queda afuera hasta que la app esté en las tiendas. Los tokens de
  mobile se siguen guardando en `device_tokens`, sin claves, y no reciben nada.

## Consecuencias

- `device_tokens` suma `p256dh` y `auth` (nullable) y `token` pasa de 512 a 2048 caracteres,
  porque un endpoint de WNS (Edge en Windows) puede pasar los 512. Una suscripción web es una
  fila `web` con el endpoint en `token`, y cuenta contra el tope de 20 dispositivos por
  persona.
- Aparece el primer endpoint que escribe sin sesión fuera de `/v1/auth`: `POST /v1/push/actions`, que
  autoriza con el token de acción de un solo uso y tiene rate limit por IP.
- Sentry no recibe el endpoint: el scrubber también limpia la descripción y los datos de los
  spans de una transacción (un span de `httpx` lleva la URL entera).
- Aparecen tres variables nuevas, una de ellas secreta, en api, worker y beat. Cambiar el par
  VAPID invalida todas las suscripciones: cada navegador tiene que volver a prender los avisos.
- Hay tres tareas periódicas nuevas o reales (recordatorios y eventos cada minuto, resumen
  cada 5 minutos), con `expires` para que una corrida atrasada no se junte con la siguiente.
- El modelo no sabe si la persona tiene los avisos prendidos: el prompt de Productividad y la
  descripción de `reminder.set` le piden que no prometa el aviso y que ofrezca prenderlo en
  «Vos».
- En iOS, Web Push funciona solo con la web instalada en la pantalla de inicio (iOS 16.4 o
  posterior). Es un límite de Safari.
- La regla 4a de `AGENTS.md` suma los avisos por Web Push: el contenido de la persona va solo
  cifrado de punta a punta hasta el navegador suscripto, y el servicio de push ve el
  endpoint, la hora, el tamaño y un `Topic` hasheado, nunca el texto.
