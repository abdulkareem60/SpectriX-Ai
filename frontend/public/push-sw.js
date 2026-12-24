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
const LABELS = { restricted_zone_entry: "Restricted zone entry", sos: "SOS: help needed", monitoring_stopped: "Monitoring stopped", drill: "DRILL: please answer" };

function describe(m) {
  if (m && m.kind === "test") return { title: "Notifications are on", body: "New incidents will appear here like this.", tag: "test", url: "/settings" };
  if (m && m.kind === "answered") {
    // Takes the place of the alert (same tag), silently: someone is on it, or it is over.
    const who = m.by || "A team device";
    return { title: m.cancelled ? "SOS cancelled" : `${who} is responding`, body: LABELS[m.event_type] || "Incident", tag: m.id, url: `/incidents?incident=${encodeURIComponent(m.id)}`, quiet: true };
  }
  if (!m || m.kind !== "incident") return { title: "SpectriX Ai", body: "Open the dashboard to see what’s new.", tag: "other", url: "/incidents" };
  const at = new Date(m.occurred_at);
  const time = isNaN(at) ? "" : new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Karachi", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).format(at);
  const camera = m.camera_id === params.get("camera") ? params.get("name") : readable(m.camera_id);
  return {
    title: (m.level ? "No answer yet · " : "") + (LABELS[m.event_type] || readable(m.event_type) || "New incident"),
    body: [m.by && `From ${m.by}`, camera, readable(m.zone_id), time].filter(Boolean).join(" · "),
    tag: m.id,
    url: `/incidents?incident=${encodeURIComponent(m.id)}`,
  };
}

// Only after the notification is really on this device: the push service's "accepted" does not prove that.
async function report(m) {
  const api = params.get("api");
  if (!api || !m || typeof m.receipt !== "string") return;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      if ((await fetch(`${api}/v1/push/receipt`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ receipt: m.receipt }) })).status < 500) return;
    } catch {
      /* offline again: try once more */
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
}

self.addEventListener("push", (e) => {
  let message = null;
  try {
    message = e.data.json();
  } catch {
    /* shown as a general notice: browsers require every push to show something */
  }
  const { title, body, tag, url, quiet } = describe(message);
  const shown = self.registration.showNotification(title, { body, tag, data: { url }, icon: "/icon-192.png", badge: "/badge-96.png", requireInteraction: tag !== "test" && !quiet, ...(quiet ? { silent: true } : { renotify: true, vibrate: [200, 100, 200] }) });
  e.waitUntil(shown.then(() => report(message)));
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
