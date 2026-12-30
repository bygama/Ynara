import Link from "next/link";
import type { ReactNode } from "react";
import { PRIVACY_CONTROLLER } from "./controller";
import "./legal.css";

/**
 * Política de privacidad pública (`/privacidad`). Server component, sin el marco de la
 * app ni sesión: la lee cualquiera, también Google al revisar el cliente OAuth.
 *
 * Cada afirmación sale del repo: ADR-007 (retención y cifrado de la memoria), ADR-010,
 * ADR-028 (inferencia por API y sus compuertas, todavía abiertas), ADR-029 (voz),
 * ADR-032 (ingreso con Google), ADR-033 (VPS de Hostinger, sin backups), ADR-034 (mail de
 * recuperación), ADR-041 (Google Calendar de solo lectura) y la regla 4a de `AGENTS.md`.
 * Si cambia uno de esos, se revisa este texto y su fecha.
 */

export const PRIVACY_UPDATED_AT = "29 de diciembre de 2026";

const LINKS = {
  anthropic: "https://www.anthropic.com/legal/privacy",
  deepinfra: "https://deepinfra.com/privacy",
  elevenlabs: "https://elevenlabs.io/privacy-policy",
  google: "https://policies.google.com/privacy",
  hostinger: "https://www.hostinger.com/legal/privacy-policy",
  googleUserData: "https://developers.google.com/terms/api-services-user-data-policy",
  googlePermissions: "https://myaccount.google.com/permissions",
  aaip: "https://www.argentina.gob.ar/aaip/datospersonales",
} as const;

function Out({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="y-legal-section">
      <h2 className="y-legal-h2">{title}</h2>
      {children}
    </section>
  );
}

export function PrivacyPolicy() {
  const { name, email } = PRIVACY_CONTROLLER;
  const mail = <a href={`mailto:${email}`}>{email}</a>;

  return (
    <main id="main" className="y-legal">
      <article className="y-legal-doc">
        <header className="y-legal-head">
          <Link href="/" className="y-legal-brand">
            Ynara
          </Link>
          <h1 className="y-legal-title">Política de privacidad</h1>
          <p className="y-legal-meta">Última actualización: {PRIVACY_UPDATED_AT}</p>
          <p>
            Ynara es un asistente personal con memoria propia. Es un proyecto de tesis en
            desarrollo. Acá contamos qué datos guarda, para qué los usa, con quién los comparte y
            cómo los controlás vos.
          </p>
        </header>

        <Section title="Quién es responsable">
          <p>
            El responsable de tus datos es {name}, autor de Ynara. Para cualquier consulta sobre tus
            datos, escribí a {mail}.
          </p>
        </Section>

        <Section title="Qué datos guarda">
          <ul>
            <li>
              <strong>Tu cuenta:</strong> tu mail, el nombre con el que querés que te llame, tu zona
              horaria y tus preferencias de la app. Si usás contraseña, se guarda solo una versión
              irreversible (un hash), nunca la contraseña. Si entrás con Google, se guarda además el
              identificador de tu cuenta de Google.
            </li>
            <li>
              <strong>Tus charlas:</strong> los mensajes que intercambiás con Ynara, hasta que se
              resumen.
            </li>
            <li>
              <strong>Tu memoria:</strong> lo que Ynara aprende de vos para acompañarte mejor:
              hechos, resúmenes de tus charlas y costumbres o preferencias.
            </li>
            <li>
              <strong>Tu organización:</strong> los eventos, las tareas y los recordatorios que
              cargás.
            </li>
            <li>
              <strong>Tu calendario de Google</strong>, si lo conectás (más abajo, en «Google
              Calendar»).
            </li>
            <li>
              <strong>Tu voz:</strong> el audio que grabás se pasa a texto y se descarta, y el de
              las respuestas también. Ynara no guarda audio: solo queda el texto, como un mensaje
              escrito.
            </li>
            <li>
              <strong>Datos técnicos:</strong> cuánto usás la IA por día, para los topes de uso; tu
              dirección IP por un rato, para frenar intentos de ingreso abusivos; y un registro de
              los cambios en tu memoria (qué tipo de cambio y cuándo, sin el contenido). Los
              registros técnicos (logs) no guardan lo que escribís, decís ni tenés en tu agenda.
            </li>
          </ul>
        </Section>

        <Section title="Para qué los usa">
          <ul>
            <li>
              Para responderte en el chat y en la voz, con el contexto de tu memoria y tu agenda.
            </li>
            <li>
              Para armar tu memoria: después de cada charla, Ynara la resume y guarda lo importante.
            </li>
            <li>Para mostrarte tu día en Hoy y en Agenda, con tus tareas y recordatorios.</li>
            <li>Para mandarte un código si pedís recuperar tu contraseña.</li>
            <li>Para cuidar la seguridad de tu cuenta y poner topes de uso.</li>
          </ul>
          <p>
            Ynara no usa tus datos para publicidad, no los vende y no entrena modelos de IA con
            ellos.
          </p>
        </Section>

        <Section title="Con quién los comparte">
          <p>
            Ynara no corre modelos de IA propios: usa los de otras empresas, por su API. A cada una
            le pasa solo lo que necesita para esa tarea.
          </p>
          <ul>
            <li>
              <strong>Anthropic</strong> genera las respuestas del chat y del agente, y los
              resúmenes de la memoria. Recibe tu mensaje y el contexto que hace falta para
              responderte: parte de tu memoria, de la charla y de tu agenda, incluidos los títulos y
              horarios de los eventos de Google Calendar.{" "}
              <Out href={LINKS.anthropic}>Su política</Out>.
            </li>
            <li>
              <strong>DeepInfra</strong> convierte textos en vectores numéricos para que Ynara
              encuentre en tu memoria lo que viene al caso. Recibe fragmentos de tu memoria y de tus
              mensajes. <Out href={LINKS.deepinfra}>Su política</Out>.
            </li>
            <li>
              <strong>ElevenLabs</strong> se encarga de la voz: recibe el audio que grabás para
              pasarlo a texto y el texto de la respuesta para leerla en voz alta.{" "}
              <Out href={LINKS.elevenlabs}>Su política</Out>.
            </li>
            <li>
              <strong>Google</strong> verifica quién sos si entrás con Google, y le da a Ynara tus
              eventos si conectás Google Calendar. Además, los mails para recuperar la contraseña
              salen por Gmail: Google ve tu dirección y el mail con el código.{" "}
              <Out href={LINKS.google}>Su política</Out>.
            </li>
            <li>
              <strong>Hostinger</strong> provee el servidor donde corren Ynara y su base de datos.{" "}
              <Out href={LINKS.hostinger}>Su política</Out>.
            </li>
          </ul>
          <p>
            Según sus condiciones para clientes de su API, Anthropic y DeepInfra no entrenan sus
            modelos con lo que reciben. ElevenLabs aplica sus propias reglas de uso y de retención.
            Cada proveedor guarda lo que recibe según su propia política.
          </p>
          <p>
            Como Ynara es un proyecto de tesis en desarrollo, todavía no firmó acuerdos de
            tratamiento de datos ni las cláusulas modelo de la AAIP con estos proveedores: el
            tratamiento se rige por las condiciones estándar de cada uno. Varios procesan los datos
            fuera de la Argentina.
          </p>
          <p>
            Fuera de estos proveedores, Ynara no comparte tus datos con nadie, salvo que lo exija la
            ley.
          </p>
        </Section>

        <Section title="Cómo se protegen">
          <ul>
            <li>Todo viaja cifrado entre tu dispositivo y Ynara (HTTPS).</li>
            <li>
              Tus mensajes, los resúmenes de tus charlas y los hechos de tu memoria se guardan
              cifrados con AES-256-GCM, con una clave propia de cada usuario. El acceso a Google
              Calendar, también.
            </li>
            <li>
              El resto (tu perfil, tus costumbres, tu agenda, tus tareas y recordatorios, y los
              vectores para buscar en la memoria) se guarda en la base de datos sin ese cifrado
              extra.
            </li>
            <li>
              Los proveedores de IA reciben el texto sin cifrar, porque lo necesitan para
              procesarlo.
            </li>
          </ul>
        </Section>

        <Section title="Cuánto tiempo se guardan">
          <ul>
            <li>
              <strong>Mensajes de las charlas:</strong> hasta que se resume la charla. Si no llega a
              resumirse, se borran unos 8 días después de que se cierra.
            </li>
            <li>
              <strong>Resúmenes de las charlas:</strong> un año. Los sensibles, como los de
              Bienestar, 180 días: lo podés cambiar en Vos, entre 30 y 365 días.
            </li>
            <li>
              <strong>Hechos, costumbres, agenda, tareas y recordatorios:</strong> mientras tengas
              la cuenta, salvo que los borres antes.
            </li>
            <li>
              <strong>Registro de cambios de la memoria:</strong> 24 meses.
            </li>
            <li>
              <strong>Código para recuperar la contraseña:</strong> 30 minutos.
            </li>
            <li>
              <strong>Eventos de Google Calendar:</strong> se actualizan solos. Los de más de 7 días
              atrás quedan hasta que desconectes el calendario o borres la cuenta.
            </li>
          </ul>
          <p>
            Ynara no hace copias de respaldo de su base de datos: lo que se borra no queda en
            ninguna copia de Ynara.
          </p>
        </Section>

        <Section title="Cómo exportar y borrar tus datos">
          <p>En Vos, entre los ajustes de tus datos. Lo que borra está al final de la pantalla:</p>
          <ul>
            <li>
              <strong>Exportar tu memoria</strong> descarga todo lo que Ynara recuerda de vos.
            </li>
            <li>
              <strong>Descargar todos tus datos</strong> descarga un archivo con tu perfil, tu
              memoria, tus charlas, tu agenda, tus tareas, tus recordatorios y el estado de Google
              Calendar (sin el acceso).
            </li>
            <li>
              <strong>Pausar la memoria</strong> hace que Ynara no guarde nada nuevo en tu memoria
              mientras esté en pausa.
            </li>
            <li>
              <strong>Borrar tu memoria</strong> borra todo lo que Ynara recuerda.
            </li>
            <li>
              <strong>Borrar tu cuenta</strong> borra en el momento la cuenta y todo lo que cuelga
              de ella, cierra tu sesión en todos los dispositivos y, si conectaste Google Calendar,
              revoca el acceso. No se puede deshacer.
            </li>
          </ul>
        </Section>

        <Section title="Google Calendar">
          <p>
            Conectarlo es opcional. Ynara pide un solo permiso, ver los eventos de tu calendario (
            <code>calendar.events.readonly</code>), y nunca crea, cambia ni borra nada en Google.
          </p>
          <ul>
            <li>
              <strong>Qué importa:</strong> solo tu calendario principal, desde 7 días atrás hasta
              90 días adelante. De cada evento, el título, el inicio, el fin, la zona horaria y si
              dura todo el día. No importa invitados, descripción, ubicación, links de videollamada
              ni adjuntos.
            </li>
            <li>
              <strong>Cuándo:</strong> al conectar, cada 30 minutos y cuando tocás «Actualizar» en
              Vos.
            </li>
            <li>
              <strong>Para qué:</strong> mostrar tus eventos en Hoy y en Agenda, encontrarlos en la
              búsqueda y tenerlos en cuenta en el chat. Por eso, cuando charlás, el título y el
              horario de un evento pueden ir a Anthropic como parte del contexto.
            </li>
            <li>
              <strong>El acceso</strong> que da Google se guarda cifrado y nunca sale del servidor.
            </li>
            <li>
              <strong>Desconectar:</strong> en Vos, «Desconectar» revoca el acceso en Google y borra
              los eventos importados. También podés quitarle el acceso desde{" "}
              <Out href={LINKS.googlePermissions}>tu cuenta de Google</Out>: en ese caso, los
              eventos ya importados quedan en Ynara hasta que lo desconectes desde Vos o borres la
              cuenta.
            </li>
          </ul>
          <p>
            El uso y la transferencia a cualquier otra app de la información que Ynara recibe de las
            APIs de Google cumplen la{" "}
            <Out href={LINKS.googleUserData}>
              Política de Datos del Usuario de los Servicios de las APIs de Google
            </Out>
            , incluidos los requisitos de Uso Limitado. Ynara no usa esa información para
            publicidad, no la vende, no entrena modelos de IA con ella y ninguna persona la lee,
            salvo que vos lo pidas, haga falta por seguridad o lo exija la ley. Solo la pasa a un
            tercero, Anthropic, para responderte cuando charlás.
          </p>
          <p lang="en" className="y-legal-note">
            Ynara&apos;s use and transfer to any other app of information received from Google APIs
            will adhere to the Google API Services User Data Policy, including the Limited Use
            requirements.
          </p>
        </Section>

        <Section title="Tus derechos">
          <p>Por la Ley 25.326 de Protección de Datos Personales, tenés derecho a:</p>
          <ul>
            <li>
              <strong>acceder</strong> a tus datos, gratis, cada seis meses, o antes si tenés un
              interés legítimo;
            </li>
            <li>
              <strong>rectificarlos</strong> o actualizarlos si están mal;
            </li>
            <li>
              <strong>suprimirlos</strong>.
            </li>
          </ul>
          <p>
            Buena parte lo podés hacer solo desde Vos: cambiar tu nombre, descargar tus datos y
            borrar tu memoria o tu cuenta. Para lo demás, escribí a {mail}. El pedido de acceso se
            responde dentro de los 10 días corridos, y el de rectificación o supresión, dentro de
            los 5 días hábiles.
          </p>
          <p>
            La Agencia de Acceso a la Información Pública (<Out href={LINKS.aaip}>AAIP</Out>), en su
            carácter de Órgano de Control de la Ley 25.326, tiene la atribución de atender las
            denuncias y reclamos que interpongan quienes resulten afectados en sus derechos por
            incumplimiento de las normas vigentes en materia de protección de datos personales.
          </p>
        </Section>

        <Section title="Cambios">
          <p>Si esta política cambia, se actualiza esta página y su fecha.</p>
        </Section>

        <Section title="Contacto">
          <p>
            {name} · {mail}
          </p>
        </Section>
      </article>
    </main>
  );
}
