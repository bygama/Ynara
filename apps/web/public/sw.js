/*
 * Service worker de Ynara: los avisos (Web Push con VAPID) y la página de «sin conexión».
 * Alcance: `/`.
 *
 * Muestra avisos, abre la app al tocarlos y resuelve los botones de un recordatorio
 * («Hecho», «En 10 minutos») sin abrirla. No se registra con mocks (MSW usa
 * `mockServiceWorker.js` en el mismo alcance).
 *
 * En caché va UNA sola cosa: `offline.html`. Nunca una página de la app, su código ni una
 * respuesta de la API: así no quedan datos de la persona ni una versión vieja de la app.
 * Cambiaste `offline.html`: subí `OFFLINE_CACHE`, y al activarse se borra la anterior.
 *
 * Se registra como `/sw.js?api=<URL de la API>`: de ahí sale a dónde mandar los botones.
 * Contrato con el backend: el payload es `{ title, body, url, tag, actions?,
 * action_token? }`, ya descifrado por el navegador.
 */

const ICON = "/icons/icon-192.png";
// Monocromo (el isotipo en blanco sobre transparente): Android lo usa en la barra de
// estado y pinta el color él.
const BADGE = "/icons/badge-96.png";
const FALLBACK_TITLE = "Ynara";
const FALLBACK_URL = "/hoy";
const ACTIONS = ["done", "snooze"];
const LOCAL_HOSTS = ["localhost", "127.0.0.1", "[::1]"];
// El navegador deja abrir una ventana solo unos segundos después del toque: si la API
// no contesta en este plazo, se corta y se abre la app mientras todavía se puede.
const ACTION_TIMEOUT_MS = 5000;

const OFFLINE_CACHE_PREFIX = "ynara-offline-";
const OFFLINE_CACHE = `${OFFLINE_CACHE_PREFIX}v1`;
const OFFLINE_URL = "/offline.html";

/**
 * La URL de la API que vino al registrar (`?api=`), o `null` si falta o no es segura:
 * https, o http solo en localhost. Sin barra al final.
 */
function readApi(href) {
  try {
    const raw = new URL(href).searchParams.get("api");
    if (!raw) return null;
    const url = new URL(raw);
    if (url.username || url.password) return null;
    const local = LOCAL_HOSTS.includes(url.hostname);
    if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) return null;
    return `${url.origin}${url.pathname}`.replace(/\/+$/, "");
  } catch {
    return null;
  }
}

const API = readApi(self.location.href);

/** El JSON del push, o `{}` si viene vacío o no es JSON. Nunca tira. */
function readPayload(data) {
  if (!data) return {};
  try {
    const parsed = data.json();
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

/** Un texto del payload, o el de reserva si no es un texto con algo. */
function text(value, fallback) {
  return typeof value === "string" && value.trim() ? value : fallback;
}

/** Solo rutas del mismo origen: cualquier otra cosa lleva a Hoy. */
function safeUrl(value, origin) {
  try {
    const url = new URL(typeof value === "string" ? value : FALLBACK_URL, origin);
    if (url.origin !== origin) return new URL(FALLBACK_URL, origin).href;
    return url.href;
  } catch {
    return new URL(FALLBACK_URL, origin).href;
  }
}

/** Cuántos botones admite el navegador (0 si no tiene). */
function maxActions() {
  const max = self.Notification?.maxActions;
  return typeof max === "number" && max > 0 ? max : 0;
}

/** Los botones conocidos del payload, hasta los que entran. */
function actionsFor(payload) {
  const max = maxActions();
  if (!max || !Array.isArray(payload.actions)) return [];
  return payload.actions
    .filter((a) => a && ACTIONS.includes(a.action) && text(a.title, ""))
    .slice(0, max)
    .map((a) => ({ action: a.action, title: a.title }));
}

/** Lo que se le pasa a `showNotification`. Con un payload roto, igual hay aviso. */
function notificationFor(payload, origin) {
  const data = { url: safeUrl(payload.url, origin) };
  const options = { body: text(payload.body, ""), icon: ICON, badge: BADGE, data };
  const tag = text(payload.tag, "");
  if (tag) options.tag = tag;
  const actions = actionsFor(payload);
  if (actions.length) {
    options.actions = actions;
    const token = text(payload.action_token, "");
    if (token) data.actionToken = token;
  }
  return { title: text(payload.title, FALLBACK_TITLE), options };
}

/** Enfoca una pestaña de Ynara y la lleva a `url`, o abre una nueva. */
async function openApp(url) {
  const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  const same = windows.find((client) => client.url === url);
  if (same) return same.focus();
  const tab = windows.find((client) => new URL(client.url).origin === self.location.origin);
  if (tab) {
    try {
      const focused = await tab.focus();
      // `navigate` solo anda en pestañas que este worker controla.
      const moved = await (focused || tab).navigate(url);
      if (moved) return moved;
    } catch {
      // Sin control de la pestaña: se abre una nueva.
    }
  }
  return self.clients.openWindow(url);
}

/**
 * Un botón del aviso: se resuelve con la API, sin sesión (el token del aviso es la
 * autorización). Si no se puede (sin API, sin token, red caída, sin respuesta en 5 s,
 * token vencido o el recordatorio ya no está), abre la app donde estaba el aviso.
 */
async function runAction(notification, action) {
  const { url, actionToken } = notification.data ?? {};
  const target = safeUrl(url, self.location.origin);
  if (API && actionToken) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ACTION_TIMEOUT_MS);
    try {
      const response = await self.fetch(`${API}/v1/push/actions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: actionToken, action }),
        credentials: "omit",
        mode: "cors",
        signal: controller.signal,
      });
      if (response.ok) {
        notification.close();
        return;
      }
    } catch {
      // Sin red o sin respuesta a tiempo: se abre la app.
    } finally {
      clearTimeout(timer);
    }
  }
  notification.close();
  await openApp(target);
}

/** Guarda la página de respaldo. Si no puede, sigue: los avisos no dependen de ella. */
async function saveOfflinePage() {
  try {
    const cache = await self.caches.open(OFFLINE_CACHE);
    // `reload`: del servidor, no de la caché del navegador.
    await cache.add(new Request(new URL(OFFLINE_URL, self.location.origin), { cache: "reload" }));
  } catch {
    // Sin red o sin lugar: sin conexión se verá la página del navegador, como siempre.
  }
}

/** Borra las versiones anteriores de la página de respaldo, y ninguna otra caché. */
async function dropOldOfflinePages() {
  const names = await self.caches.keys();
  await Promise.all(
    names
      .filter((name) => name.startsWith(OFFLINE_CACHE_PREFIX) && name !== OFFLINE_CACHE)
      .map((name) => self.caches.delete(name)),
  );
}

/** La página pedida, siempre de la red; si no hay red, la de respaldo. */
async function pageOrOffline(request) {
  try {
    return await self.fetch(request);
  } catch (error) {
    const cache = await self.caches.open(OFFLINE_CACHE);
    const offline = await cache.match(OFFLINE_URL);
    if (offline) return offline;
    throw error;
  }
}

self.addEventListener("install", (event) => {
  self.skipWaiting();
  event.waitUntil(saveOfflinePage());
});

self.addEventListener("activate", (event) => {
  event.waitUntil(Promise.all([self.clients.claim(), dropOldOfflinePages()]));
});

self.addEventListener("fetch", (event) => {
  // Solo abrir una página de la app. El resto (la API, el código, las imágenes) sigue de
  // largo, sin pasar por acá.
  const { request } = event;
  if (request.mode !== "navigate" || request.method !== "GET") return;
  if (new URL(request.url).origin !== self.location.origin) return;
  event.respondWith(pageOrOffline(request));
});

self.addEventListener("push", (event) => {
  // Con `userVisibleOnly` cada push muestra un aviso, aunque el payload venga roto.
  const { title, options } = notificationFor(readPayload(event.data), self.location.origin);
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener("notificationclick", (event) => {
  if (ACTIONS.includes(event.action)) {
    event.waitUntil(runAction(event.notification, event.action));
    return;
  }
  // Un toque en el cuerpo del aviso: abre la app donde dice el aviso.
  event.notification.close();
  const url = safeUrl(event.notification.data?.url, self.location.origin);
  event.waitUntil(openApp(url));
});
