// Dedicated push worker. It never caches pages or application assets.
// Accepts Firebase Cloud Messaging data messages ({ data: { title, body, url, tag } })
// and plain JSON payloads ({ title, body, data: { url } }).
self.addEventListener("push", (event) => {
  if (!event.data) return;
  let payload = {};
  try { payload = event.data.json(); } catch { payload = { body: event.data.text() }; }
  const fcm = payload.data && typeof payload.data === "object" && typeof payload.data.title === "string" ? payload.data : null;
  const title = (fcm && fcm.title) || (payload.notification && payload.notification.title) || payload.title || "SiloShop";
  const body = (fcm && fcm.body) || (payload.notification && payload.notification.body) || payload.body || "لديك إشعار جديد";
  const url = (fcm && fcm.url) || (payload.data && payload.data.url) || "/notifications";
  // While a SiloShop page is on screen, its in-app alert already shows this; skip the duplicate.
  event.waitUntil(clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
    if (list.some((c) => c.visibilityState === "visible" && new URL(c.url).origin === self.location.origin)) return;
    return self.registration.showNotification(title, {
    body,
    icon: payload.icon || "/pwa-192x192.png",
    badge: payload.badge || "/pwa-192x192.png",
    tag: (fcm && fcm.tag) || undefined,
    vibrate: [100, 50, 100],
    data: { url },
    actions: [{ action: "open", title: "فتح" }, { action: "close", title: "إغلاق" }],
    dir: "rtl", lang: "ar",
    renotify: !!(fcm && fcm.tag),
    });
  }));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  if (event.action === "close") return;
  const raw = event.notification.data && event.notification.data.url;
  // Same-site paths only: "/\\host" and "//host" would otherwise leave the site.
  const path = typeof raw === "string" && /^\/(?![\/\\])[^\\\s]*$/.test(raw) ? raw : "/notifications";
  const target = new URL(path, self.location.origin).href;
  event.waitUntil(clients.matchAll({ type: "window", includeUncontrolled: true }).then((clientList) => {
    const existing = clientList.find((client) => client.url === target && "focus" in client);
    if (existing) return existing.focus();
    // App pages sit outside this worker's scope, so navigate() on them rejects.
    // Only reuse a tab this worker controls; otherwise always open the target.
    const open = () => clients.openWindow && clients.openWindow(target);
    const controlled = clientList.find((client) => client.url.startsWith(self.registration.scope) && "navigate" in client);
    if (!controlled) return open();
    return controlled.navigate(target).then((c) => (c ? c.focus() : open())).catch(open);
  }));
});
