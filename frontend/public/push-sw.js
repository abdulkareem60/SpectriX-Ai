// Shows incident notifications while the dashboard is closed. It stores nothing and never handles page requests.
// The page registers it as /push-sw.js?camera=<id>&name=<name>, so alerts use the same camera name as the dashboard.
const params = new URL(self.location.href).searchParams;

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

const readable = (id) =>
  String(id || "")
    .split(/[-_]+/)
    .filter(Boolean)
    .map((w, i) => (i === 0 ? w[0].toUpperCase() + w.slice(1) : w.length === 1 ? w.toUpperCase() : w))
    .join(" ");
const LABELS = { restricted_zone_entry: "Restricted zone entry", weapon_detected: "Possible weapon" };
const WEAPONS = { gun: "Possible gun", knife: "Possible knife" };

function describe(m) {
  if (m && m.kind === "test") return { title: "Notifications are on", body: "New incidents will appear here like this.", tag: "test", url: "/settings" };
  if (!m || m.kind !== "incident") return { title: "SpectriX Ai", body: "Open the dashboard to see what’s new.", tag: "other", url: "/incidents" };
  const at = new Date(m.occurred_at);
  const time = isNaN(at) ? "" : new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Karachi", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).format(at);
  const camera = m.camera_id === params.get("camera") ? params.get("name") : readable(m.camera_id);
  return {
    title: (m.event_type === "weapon_detected" && WEAPONS[m.weapon_class]) || LABELS[m.event_type] || readable(m.event_type) || "New incident",
    body: [camera, m.zone_id ? readable(m.zone_id) : m.event_type === "weapon_detected" ? "check the snapshot" : "", time].filter(Boolean).join(" · "),
    tag: m.id,
    url: `/incidents?incident=${encodeURIComponent(m.id)}`,
  };
}

self.addEventListener("push", (e) => {
  let message = null;
  try {
    message = e.data.json();
  } catch {
    /* shown as a general notice: browsers require every push to show something */
  }
  const { title, body, tag, url } = describe(message);
  e.waitUntil(self.registration.showNotification(title, { body, tag, data: { url }, icon: "/icon-192.png", badge: "/badge-96.png", requireInteraction: tag !== "test", vibrate: [200, 100, 200] }));
});

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const url = new URL((e.notification.data && e.notification.data.url) || "/incidents", self.location.origin).href;
  e.waitUntil(
    (async () => {
      // Reuse an open Incidents page only. Any other page may be sending this phone's camera: leaving it would stop monitoring.
      const open = (await self.clients.matchAll({ type: "window" })).find((c) => new URL(c.url).pathname === "/incidents");
      if (open) {
        try {
          await (await open.navigate(url)).focus();
          return;
        } catch {
          /* the page is going away: open a new one */
        }
      }
      await self.clients.openWindow(url);
    })(),
  );
});
