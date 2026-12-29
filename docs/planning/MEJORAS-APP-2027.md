# Mejoras de la app: lista para ir tachando

> Hecha el 2026-12-29 sobre `main` en `c836e3b1`, después de la entrega de la tesis. Cubre la
> app de la persona (`apps/web`, diseño nuevo) y lo que necesita del backend.
>
> **Cómo se armó:** recorrido en el navegador con datos de prueba (compu, tablet y celular,
> cuenta con datos y cuenta nueva), lectura del código, prueba automática de accesibilidad
> (axe) y comparación con productos parecidos.

## Cómo leerla

- Marcá `[x]` cuando esté mergeado **y** mirado en compu y en celular.
- **[V]** = comprobado en pantalla, ejecutando o leyendo el código. **[I]** = falta comprobarlo.
- **Tamaño:** chico, medio o grande, según cuánto toca.
- **Back** = necesita cambios en el backend. Sin esa marca, alcanza con la web.
- Las rutas son desde `apps/web/src/`, salvo las que empiezan con `apps/` o `packages/`.
- Cada tanda está pensada para uno o dos PRs, con un commit por ítem.

## Orden propuesto

| Tanda | Qué deja | Ítems |
|---|---|---|
| 1 | Nada queda mal guardado ni falla en silencio | MEJ-01 a MEJ-11 |
| 2 | Cuenta y seguridad completas | MEJ-12 a MEJ-18 |
| 3 | Agenda y pendientes se manejan sin pedirle al chat | MEJ-19 a MEJ-29 |
| 4 | Sin defectos a la vista | MEJ-30 a MEJ-43 |
| 5 | Chat y voz redondos | MEJ-44 a MEJ-59 |
| 6 | Movimiento y respuesta de producto premium | MEJ-60 a MEJ-65 |
| 7 | Primer uso, instalación y avisos | MEJ-66 a MEJ-72 |
| — | Decisiones e ideas de producto | DEC-01 a DEC-05 e IDEA-01 a IDEA-15 |

Las piezas con que se construyen las tandas 2 a 7 están en
[COMPONENTES-UI-2027.md](./COMPONENTES-UI-2027.md).

La 1 va primero porque son errores que la persona no ve hasta que le fallan. Las tandas 3, 4 y
5 se pueden hacer en paralelo si no tocan los mismos archivos.

---

## Tanda 1 — Que nada quede mal ni falle callado

- [ ] **MEJ-01 · Las fechas con mes se leen mal.** «Dentista el 15 de marzo» propone el 15 de
      **enero**; «15/3 a las 10» propone mañana; «en 2 horas», escrito a las 13, propone las
      14. La vista previa ayuda, pero es fácil no verlo. Hay que leer mes, `dd/mm` y tiempos
      relativos, con tests. `features/agenda/nuevo/parseWhen.ts:124`. Medio. [V]
- [ ] **MEJ-02 · Hoy y Agenda pueden no mostrar lo que Ynara acaba de hacer.** Al terminar un
      turno con acciones no se refresca nada; solo lo hace «Deshacer», y sin los recordatorios.
      Tampoco se refresca al volver a la app. `features/chat/components/MessageActions.tsx:331`,
      `app/providers.tsx:35`. Chico. [V] en código, [I] cuánto se nota.
- [ ] **MEJ-03 · Si la voz falla, no dice nada.** Con la IA caída o el límite del día alcanzado,
      la esfera vuelve a «Tocá para hablar» sin explicar. `features/chat/spokenReply.ts:24`,
      `features/chat/useVoice.ts:443`. Chico. [V]
- [ ] **MEJ-04 · Si no se guarda el tilde de un pendiente, se destilda sin avisar.**
      `features/today/nuevo/HoyScreen.tsx:546`. Chico. [V]
- [ ] **MEJ-05 · Un error al cargar recordatorios se ve como «no hay».**
      `features/agenda/nuevo/AgendaScreen.tsx:166`. Falta estado de carga y de error con
      «Reintentar», también en Hoy. Chico. [V]
- [ ] **MEJ-06 · Salir del chat mientras responde corta la respuesta.** El backend la termina,
      pero la persona ve solo un pedazo. Hay que mantener el turno vivo por encima de la
      pantalla. `features/chat/useChatStream.ts:426`. Medio. [V]
- [ ] **MEJ-07 · Un evento encontrado en el buscador puede dar «No encontré ese evento».** El
      enlace pide todos los eventos sin rango y el backend devuelve de a 100.
      `features/agenda/nuevo/data.ts:41`, `apps/backend/app/api/v1/events.py:110`. Pasa con
      calendarios grandes de Google. Pasar la fecha en el enlace. Chico. [V] en código.
- [ ] **MEJ-08 · «Todos tus recuerdos» no son todos.** Trae hasta 50 por capa y no lo dice.
      `packages/core/src/features/memory/api.ts:39`, `apps/backend/app/api/v1/memory.py:185`.
      Sumar «Ver más» y buscar en todos, no solo en lo cargado. Chico. [V] en código.
- [ ] **MEJ-09 · «Recordame algo» puede abrir un modo que no crea recordatorios.** Solo
      Productividad los crea, y Hoy y Memoria usan el modo del momento. Agenda ya lo resuelve.
      `features/today/nuevo/HoyScreen.tsx:817`, `components/frame/GlobalField.tsx:44`.
      Chico. [V]
- [ ] **MEJ-10 · Tocar una sugerencia de ejemplo la manda de una.** «Agendame el dentista mañana
      a las 19» sale sin confirmar y puede crear un evento real. Las que escriben tendrían que
      completar el campo. `features/chat/v2/ChatHomeV2.tsx:46`. Chico. [V] que se manda, [I] que
      lo cree.
- [ ] **MEJ-11 · «Cómo te fue hoy» no es solo de hoy.** Muestra las últimas tareas hechas de
      cualquier fecha y no usa los eventos, aunque lo promete.
      `apps/backend/app/services/today.py:217`, `features/today/nuevo/DayRecapSheet.tsx:35`.
      Guardar cuándo se completó una tarea pide migración. Medio, **back**. [V]

## Tanda 2 — Cuenta y seguridad

Toca autenticación: PR de backend y PR de web por separado, con review aparte.

- [ ] **MEJ-12 · Cambiar la contraseña desde Vos.** Hoy solo existe recuperarla por mail. Pide la
      actual y la nueva, cierra las otras sesiones y deja abierta esta.
      `apps/backend/app/api/v1/auth.py:397`. Medio, **back**. [V]
- [ ] **MEJ-13 · Crear una contraseña si entraste con Google.** Está previsto en
      [ADR-032](../architecture/adrs/ADR-032-ingreso-con-google-y-recuperacion.md) (D4) y no se
      hizo. Chico después de MEJ-12, **back**. [V]
- [ ] **MEJ-14 · Mostrar el mail de la cuenta y cómo se entra** (contraseña, Google o los dos).
      `features/profile/components/vos/VosView.tsx`. Chico. [V]
- [ ] **MEJ-15 · «Cerrar sesión en los otros dispositivos».** El backend ya puede cortar todas
      las sesiones de una cuenta; falta cómo pedirlo. Chico, **back**. [V]
- [ ] **MEJ-16 · Requisitos de la contraseña a la vista.** Que se marquen mientras se escribe y
      avise si está Bloq Mayús. La misma pieza sirve para el alta, recuperar y cambiar. Hoy el
      requisito está solo en el texto de ejemplo, que desaparece al escribir. Chico. [V]
- [ ] **MEJ-17 · Ordenar Vos en secciones.** Son 7 grupos y 21 filas, casi 4 pantallas de celular:
      Cuenta y seguridad, Preferencias, Avisos, Datos y privacidad, Plan. Lo que borra, aparte y
      al final. `features/profile/components/vos/VosView.tsx`. Medio. [V]
- [ ] **MEJ-18 · Borrar cuenta y borrar memoria con el diseño nuevo.** Usan la hoja y los botones
      anteriores y mezclan «mi cuenta» con «tu cuenta».
      `features/profile/components/DeleteAccountDialog.tsx:166`,
      `features/profile/components/WipeMemoryDialog.tsx`. Chico. [V]

## Tanda 3 — Agenda y pendientes de verdad

- [ ] **MEJ-19 · Editar un evento.** Hoy solo se puede borrar. El diseño anterior tenía el
      formulario y el arrastre. `features/agenda/nuevo/EventSheet.tsx:76`,
      `features/agenda/components/EventEditSheet.tsx`. Después, arrastrar en Semana. Medio. [V]
- [ ] **MEJ-20 · Un «+» para crear eventos en el celular.** En Semana y Mes no hay ninguno.
      `features/agenda/nuevo/AgendaScreen.tsx:643`. Chico. [V]
- [ ] **MEJ-21 · Crear y editar recordatorios a mano.** Solo se crean pidiéndoselo al chat; el
      backend ya lo permite. `features/agenda/nuevo/ReminderSheet.tsx:86`. Medio. [V]
- [ ] **MEJ-22 · Elegir día y hora de un pendiente.** Solo se puede pasar a Hoy, Mañana o La
      semana que viene, siempre a las 9. `features/today/nuevo/TaskSheet.tsx:20`. Chico. [V]
- [ ] **MEJ-23 · «Más opciones» al crear un evento.** Lugar, todo el día, repetición y más de 3
      horas. `features/agenda/nuevo/NewEventSheet.tsx:87`. Medio. [V]
- [ ] **MEJ-24 · Eventos que se repiten: solo este día o toda la serie.** Hoy se borra la serie
      entera y no se ve cada cuánto se repite. `features/agenda/nuevo/EventSheet.tsx:59`. Medio.
      [V] el límite, [I] que alcance con lo que ya acepta el backend.
- [ ] **MEJ-25 · Recordatorios en Semana y Mes.** No aparecen, y la vista puede decir «Nada
      agendado». `features/agenda/nuevo/AgendaScreen.tsx:338`. Chico. [V]
- [ ] **MEJ-26 · «Deshacer» y «Hechos» en pendientes.** Uno tildado por error desaparece al salir
      de Hoy. `features/today/nuevo/HoyScreen.tsx:201`. Chico. [V]
- [ ] **MEJ-27 · «Y N más» en Para después.** Muestra 3 o 4 y no deja ver el resto.
      `features/today/nuevo/HoyScreen.tsx:759`. Chico. [V]
- [ ] **MEJ-28 · Entender la fecha al sumar un pendiente.** «Pagar la luz mañana» queda sin fecha.
      Va después de MEJ-01. `features/today/nuevo/HoyScreen.tsx:550`. Chico. [V]
- [ ] **MEJ-29 · Aprovechar Mes en el celular.** Media pantalla queda vacía debajo de la grilla:
      mostrar ahí lo del día elegido. `features/agenda/nuevo/MonthGrid.tsx`. Medio. [V]

## Tanda 4 — Defectos a la vista

- [ ] **MEJ-30 · Barra horizontal en las hojas laterales (compu).** Se midió un desborde de 440 px
      al abrir dos hojas distintas. Falta ver si queda en reposo. Se corrige cortando el
      desborde del panel. `styles/kit.css:1531`. Chico. [V] el desborde.
- [ ] **MEJ-31 · Recuadro azul de esquinas rectas en «Sumar un pendiente».**
      `features/today/today.css:215`. Chico. [V]
- [ ] **MEJ-32 · Buscador (Ctrl+K):** foco cortado arriba y abajo, y barra de desplazamiento del
      sistema a la vista. `styles/kit.css:1833`. Chico. [V]
- [ ] **MEJ-33 · La barra del navegador queda azul oscuro con Marfil.** Tiene que seguir el tema,
      igual que la pantalla de arranque de la app instalada. `config/site.ts:8`,
      `app/manifest.ts:26`. Chico. [V]
- [ ] **MEJ-34 · «Escribile a Ynara…» se corta en el celular** dentro de una charla.
      `features/chat/v2/Composer.tsx`. Chico. [V]
- [ ] **MEJ-35 · Columna derecha vacía en Chat sin charlas,** y «0 charlas» en Vos. Mostrar
      recomendaciones. Mirar también Hoy y Agenda en una cuenta sin nada, que no se pudo probar
      con los datos simulados. `features/chat/v2/ChatSlots.tsx`,
      `components/frame/SavedFan.tsx`. Chico. [V] Chat y Vos, [I] Hoy y Agenda.
- [ ] **MEJ-36 · Pantallas de error y carga con el diseño nuevo,** más una para cuando falla la
      app entera y otra en la bienvenida, que hoy puede mostrar el error crudo.
      `app/not-found.tsx:16`, `app/(app)/error.tsx:35`, `app/(app)/loading.tsx:21`,
      `features/onboarding/hooks/useCompleteOnboarding.ts:123`. Medio. [V]
- [ ] **MEJ-37 · Aviso de «sin conexión» en toda la app** y una página simple para abrirla
      instalada sin internet. `features/today/components/HoyView.tsx:86`,
      `apps/web/public/sw.js`. Medio. [V] el aviso, [I] la app instalada.
- [ ] **MEJ-38 · Micrófono bloqueado:** explicar cómo habilitarlo en cada navegador y ofrecer
      «Reintentar». `features/voice/VoiceScreen.tsx:54`. Chico. [V]
- [ ] **MEJ-39 · En Semana (celular), lo de todo el día no dice qué día es.**
      `features/agenda/nuevo/WeekGrid.tsx:272`. Chico. [V]
- [ ] **MEJ-40 · Opciones múltiples que parecen de una sola.** En la bienvenida se puede elegir
      más de una, pero llevan un círculo. `features/onboarding/steps`. Chico. [V]
- [ ] **MEJ-41 · Dos ajustes de accesibilidad.** Las tarjetas de atrás se anuncian sin su fecha, y
      el campo «Decile algo a Ynara» queda fuera de las zonas de la página. Es lo único que
      marcó axe en Hoy, Agenda, Memoria, Vos y Chat. `components/kit/StackCards.tsx`,
      `components/frame/GlobalField.tsx`. Chico. [V]
- [ ] **MEJ-42 · Título de la pestaña con el nombre de la charla,** no «Conversación», y la hora
      de cada mensaje. `app/(app)/chat/[sessionId]/page.tsx:5`. Chico. [V]
- [ ] **MEJ-43 · Textos parejos.** Chico. [V]
      - «charla» y «conversación» se mezclan: `components/frame/DefaultSlots.tsx:42`.
      - «no pude» y «no pudimos»: `features/integrations/useGoogleCalendarConnect.ts:110`.
      - «1 mensajes» y «entraron 1 eventos»: `features/chat/v2/ChatSlots.tsx:109`,
        `features/profile/components/vos/VosCalendarRow.tsx:51`.
      - «mañana 16 hs» arranca en minúscula en la tarjeta de Hoy.
      - «prioridades» donde la app dice «pendientes».

## Tanda 5 — Chat y voz

- [ ] **MEJ-44 · «Reintentar» cuando la IA no está disponible.**
      `features/chat/components/MessageBubble.tsx:218`. Chico. [V]
- [ ] **MEJ-45 · En voz, mostrar qué hizo y ofrecer «Deshacer»,** como en el chat.
      `features/voice/VoiceScreen.tsx:485`. Medio. [V]
- [ ] **MEJ-46 · «Ver» en las tarjetas de acción:** abrir el evento, el pendiente o el recuerdo.
      `features/chat/components/MessageActions.tsx:341`. Chico. [V]
- [ ] **MEJ-47 · Al crear un recordatorio, decir si este dispositivo no va a avisar** y ofrecer
      «Prender avisos». `features/chat/components/MessageActions.tsx:175`. Chico. [V]
- [ ] **MEJ-48 · Con la memoria en pausa, decirlo.** Hoy sale «No se pudo guardar».
      `features/chat/components/MessageActions.tsx:226`. Chico. [V]
- [ ] **MEJ-49 · Buscar en las conversaciones** y saltar al mensaje.
      `features/chat/v2/HistorySheet.tsx:66`. Medio. [V]
- [ ] **MEJ-50 · Renombrar y fijar conversaciones.** Medio. [V]
- [ ] **MEJ-51 · No perder lo escrito en el inicio del chat** y marcar «Borrador» en la lista.
      `features/chat/v2/ChatHomeV2.tsx:35`. Chico. [V]
- [ ] **MEJ-52 · Copiar limpio.** Hoy pega asteriscos y numerales en WhatsApp. Sumar «Copiar» en
      los bloques de código. `features/chat/useCopy.ts:32`. Chico. [V]
- [ ] **MEJ-53 · «Escuchar» en una respuesta puntual,** sin prender la lectura de todas. Gasta
      cuota de voz. Chico. [V]
- [ ] **MEJ-54 · Escribir cómodo en el celular.** Enter siempre manda, así que no hay forma de
      bajar de renglón; y falta ver si el teclado tapa el campo.
      `features/chat/v2/Composer.tsx:135`, `app/layout.tsx:31`. Medio. [V] el Enter, [I] el
      teclado.
- [ ] **MEJ-55 · Explicar cuando una conversación no está en este dispositivo.** El enlace manda a
      Hoy sin decir nada. `app/(app)/chat/[sessionId]/ChatRoute.tsx:32`. Chico. [V]
- [ ] **MEJ-56 · Compartir o descargar una conversación,** con vista previa. Chico. [V]
- [ ] **MEJ-57 · Avisar que se guardan 30 conversaciones** de hasta 100 mensajes, y que dos
      pestañas no se pisen. `packages/core/src/features/chat/persistence.ts:5`. Chico. [V] los
      topes, [I] las pestañas. Se rehace si sale DEC-01.
- [ ] **MEJ-58 · Decir por qué no se puede editar un mensaje** cuando Ynara ya hizo algo, y
      ofrecer usarlo como mensaje nuevo. `features/chat/components/MessageList.tsx:211`.
      Chico. [V]
- [ ] **MEJ-59 · Atajos de teclado que funcionen y se encuentren.** Uno de la ayuda no anda y no
      hay cómo abrirla desde la pantalla. `features/chat/shortcuts.ts:40`. Chico. [V]

## Tanda 6 — Movimiento y respuesta

Con los resortes que ya tiene el kit y respetando «reducir animaciones». Las recetas gratuitas de
[transitions.dev](https://transitions.dev/) sirven de referencia; no hace falta instalar nada.

- [ ] **MEJ-60 · Listas que entran, salen y se acomodan:** pendientes, recordatorios y
      conversaciones. Hoy aparecen y desaparecen de golpe. Medio. [V]
- [ ] **MEJ-61 · Botones con estado:** texto, cargando y tilde, sin cambiar de ancho. Una sola
      pieza del kit para Guardar, Exportar y Borrar. Medio. [V]
- [ ] **MEJ-62 · La tarjeta se transforma en su detalle:** evento en su hoja, charla en su
      pantalla. Hoy solo hay un fundido. Primero una prueba aparte, porque Next marca esa opción
      como [experimental](https://nextjs.org/docs/app/api-reference/config/next-config-js/viewTransition).
      `app/(app)/template.tsx`. Grande. [V]
- [ ] **MEJ-63 · Números que cambian con movimiento:** uso del plan y cuenta regresiva. Chico. [V]
- [ ] **MEJ-64 · Errores de formulario que se notan:** un movimiento corto y el foco en el primer
      campo con error. Chico. [V] que no hay movimiento, [I] el foco en todos.
- [ ] **MEJ-65 · Reordenar pendientes arrastrando** y deslizar para completar en el celular.
      Medio, **back** si hay que guardar el orden. [I]

## Tanda 7 — Primer uso, instalación y avisos

- [ ] **MEJ-66 · Primer logro en un minuto.** Preguntar «¿Qué no te podés olvidar esta semana?» y
      crearlo ahí mismo. Medio. [V] que hoy no pasa.
- [ ] **MEJ-67 · Bienvenida más corta.** Son 6 pasos y 4 láminas antes de usar algo. Dejar cuenta,
      nombre y para qué la querés; el resto, más adelante. `features/onboarding/steps`. Medio. [V]
- [ ] **MEJ-68 · Ofrecer instalarla en el momento justo:** al crear el primer recordatorio, con un
      aviso de prueba. En iPhone los avisos
      [solo llegan con la app instalada](https://firt.dev/notes/pwa-ios/).
      `features/profile/components/InstallAppGroup.tsx`. Chico. [V]
- [ ] **MEJ-69 · Accesos al mantener apretado el ícono** (Hablar, Hoy, Nuevo recordatorio) **y
      número de pendientes en el ícono.** Los accesos no andan en iPhone. `app/manifest.ts`.
      Chico. [V]
- [ ] **MEJ-70 · Elegir cuándo avisa** (anticipación y hora de la mañana) y que al tocar el aviso se
      abra lo que corresponde. `features/profile/components/vos/VosPushGroup.tsx:46`,
      `apps/backend/app/workflows/event_alerts.py:97`. Medio, **back**. [V]
- [ ] **MEJ-71 · Vista previa al compartir el enlace de la app** (imagen y texto). `app/layout.tsx`.
      Chico. [V]
- [ ] **MEJ-72 · Ayuda y contacto dentro de la app,** y términos de uso. Chico; los términos los
      revisa alguien de legales. [V]

---

## Para decidir

- [ ] **DEC-01 · ¿Las conversaciones te siguen a otro dispositivo?** Hoy viven solo en el navegador
      donde charlaste. Guardarlas en el servidor cambia lo que se promete sobre privacidad y pide
      ADR. Propuesta: guardarlas cifradas y que se puedan apagar. Grande, **back**.
- [ ] **DEC-02 · ¿Guardar el ánimo de la bienvenida como recuerdo?** «¿Cómo viene tu día?» queda
      como un hecho permanente, y mañana ya no es cierto.
      `apps/backend/app/services/onboarding_seed.py:86`. Propuesta: sacarlo. Toca tablas sagradas:
      aprobación formal.
- [ ] **DEC-03 · ¿Se puede cambiar el mail de la cuenta?** Pide confirmar el nuevo y mandarle un
      código, algo que [ADR-034](../architecture/adrs/ADR-034-recuperar-la-contrasena-por-mail.md)
      no contempla. Medio, **back**.
- [ ] **DEC-04 · ¿Corregir Momentos?** La pantalla dice «Corregir u olvidar» y ahí solo se puede
      olvidar. `features/memory/components/MemoriaView.tsx:504`. Corregirlos de verdad toca tablas
      sagradas. Las Costumbres no: el backend ya lo permite y va en KIT-37 de
      [COMPONENTES-UI-2027.md](./COMPONENTES-UI-2027.md).
- [ ] **DEC-05 · ¿Ynara busca en internet?** Hoy no. Pide un tope por persona, porque se paga cada
      búsqueda. Medio, **back**.

## Ideas de producto

En orden de cuánto creo que ayudan. Son propuestas, no compromisos.

- [ ] **IDEA-01 · Vencimientos argentinos.** Monotributo, recategorización, servicios, alquiler y
      tarjeta, con aviso antes. Se hace con una tabla revisada, sin IA. Una fecha mal cuesta plata:
      mostrar la fuente oficial y cuándo se revisó. Medio, **back**.
- [ ] **IDEA-02 · Descargar la cabeza por voz.** Hablás de corrido y salen varios pendientes y
      recordatorios para confirmar. Todoist
      [lo sumó en 2026](https://techcrunch.com/2026/01/21/todoists-app-now-lets-you-add-tasks-to-your-to-do-list-by-speaking-to-its-ai/).
      Medio, **back**, gasta voz y modelo.
- [ ] **IDEA-03 · Foto a evento o vencimiento.** Una factura, un turno o un flyer. Manda la imagen
      al proveedor de IA, así que depende de la propuesta de adjuntos
      ([bygama/Ynara#610](https://github.com/bygama/Ynara/pull/610)). Medio, **back**.
- [ ] **IDEA-04 · Plan de estudio desde la fecha del final.** Temario y fecha se vuelven sesiones en
      la agenda y preguntas de práctica. Medio, **back**.
- [ ] **IDEA-05 · «¿Lo hiciste?» con un toque.** Después de un vencimiento: hecho, mañana o ya no
      va. Con un máximo por día. Chico, **back**.
- [ ] **IDEA-06 · Compartir a Ynara desde WhatsApp (Android).** Un mensaje se vuelve pendiente. Trae
      texto de terceros: mostrarlo antes de guardar. En iPhone, un botón para pegar. Chico.
- [ ] **IDEA-07 · Compartir desde Ynara a WhatsApp** una lista, un plan o un evento, con vista
      previa. Chico.
- [ ] **IDEA-08 · Mejor resumen de la mañana.** Ya existe a las 8:30; sumarle vencimientos,
      feriados y clima. Chico, **back**.
- [ ] **IDEA-09 · Listas:** súper, valija, trámite. Un pendiente con ítems adentro. Medio, **back**.
- [ ] **IDEA-10 · Resumen de la semana,** sin rachas ni puntos: qué hiciste, qué quedó y una
      sugerencia. Nada de Bienestar en el aviso. Chico, **back**.
- [ ] **IDEA-11 · Dólar y feriados con dato real,** no de memoria del modelo, con fuente y hora.
      Hay APIs gratuitas de la comunidad, sin garantía. Chico, **back**.
- [ ] **IDEA-12 · Corregir el recuerdo desde la respuesta.** El chat ya muestra qué recuerdos tenía a
      mano; sumar «Corregir» y «Olvidar» ahí. Chico.
- [ ] **IDEA-13 · Guías de trámites** de ANSES, ARCA y Mi Argentina, con pasos y enlace oficial.
      Empezar por cinco. Nunca pedir la Clave Fiscal. Medio, con mantenimiento.
- [ ] **IDEA-14 · Turnos médicos:** recordatorio, qué llevar y qué preguntar. Es dato de salud:
      necesita consentimiento claro y no dar consejo médico. Chico.
- [ ] **IDEA-15 · Reenviar un mail y que salga un recordatorio.** Choca con ADR-034 y puede traer
      instrucciones maliciosas en el mail: siempre confirmar. Medio, **back** y ADR.

## Lo que no conviene

- **Ynara adentro de WhatsApp.** Meta restringe los asistentes de uso general; su página de
  [proveedores de IA](https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing/ai-providers)
  nombra los países donde los permite y Argentina no figura. Revisarlo si cambia.
- **Recordatorios por WhatsApp para todos.** Se paga por mensaje y no entra en el plan gratis.
- **Prometer widgets en la pantalla de inicio.** No encontramos soporte para apps web.
- **Entrar a ARCA, ANSES o el banco en nombre de la persona.** Demasiado riesgo.
- **Rachas, puntos o un mensaje diario del modelo.** Suman culpa o costo sin ayudar.

## Ya anda bien

Para no volver a proponerlo: deshacer al borrar, al crear eventos y al posponer; parar, repetir y
editar en el chat; tarjetas de lo que Ynara hizo; buscador general; recordatorios que se repiten
por día suelto; primeros pasos con datos reales; estados del permiso de avisos y aviso de prueba;
pausa, vencimiento y exportación de la memoria; recuperar la contraseña por mail; contraste y
lectura con teclado.

## Se sigue en otro lado

- Al parar un turno, la nota previa queda como respuesta:
  [bygama/Ynara#680](https://github.com/bygama/Ynara/issues/680).
- El chat no encuentra bien los eventos que se repiten: arreglo en pausa, sin PR todavía.

## Falta revisar

Una conversación de voz real, un iPhone y un Android de verdad (teclado, app instalada, avisos), y
Hoy y Agenda en una cuenta sin nada cargado.
