// Incident notifications on this device (Web Push). The API sends them; public/push-sw.js shows them.

import { fetchPushKey, removePush, savePush, sendTestPush } from "./api";
import { MONITORED_CAMERA } from "./cameras";
import { API_BASE_URL } from "./config";

/**
 * install: an iPhone or iPad, where this works only from the Home Screen. blocked: refused in the browser's settings.
 * unavailable: not set up on the server.
 */
export type PushState = "on" | "off" | "blocked" | "install" | "unsupported" | "unavailable";

const RENEWED = "spectrix-push-renewed";
const RENEW_EVERY_MS = 24 * 3_600_000; // the API forgets a device that was not renewed for 30 days

const isApple = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.userAgent.includes("Macintosh") && navigator.maxTouchPoints > 1);

function blocker(): PushState | null {
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) return isApple() ? "install" : "unsupported";
  return Notification.permission === "denied" ? "blocked" : null;
}

const bytes = (b64url: string) => Uint8Array.from(atob(b64url.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

function sameKey(sub: PushSubscription, key: string): boolean {
  const used = sub.options.applicationServerKey;
  if (!used) return true; // not reported by this browser
  const a = new Uint8Array(used);
  const b = bytes(key);
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

const registration = () => navigator.serviceWorker.getRegistration("/");
const subscription = async () => (await registration())?.pushManager.getSubscription() ?? null;

function remember(uid: string | null) {
  try {
    if (uid) localStorage.setItem(RENEWED, `${uid}:${Date.now()}`);
    else localStorage.removeItem(RENEWED);
  } catch {
    /* renewed again next time */
  }
}

async function subscribe(token: string, uid: string, key: string) {
  const names = MONITORED_CAMERA ? { camera: MONITORED_CAMERA.id, name: MONITORED_CAMERA.name } : undefined;
  // `api`: where the service worker reports that it has shown a notification.
  const worker = `/push-sw.js?${new URLSearchParams({ ...names, api: API_BASE_URL })}`;
  await navigator.serviceWorker.register(worker, { scope: "/", updateViaCache: "none" });
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (sub && !sameKey(sub, key)) {
    await sub.unsubscribe(); // the server's key was replaced: the old subscription can never receive anything again
    sub = null;
  }
  sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes(key) });
  const { endpoint, keys } = sub.toJSON();
  await savePush(token, { endpoint: endpoint!, keys: { p256dh: keys!.p256dh, auth: keys!.auth } });
  remember(uid);
}

export async function pushState(token: string): Promise<PushState> {
  const b = blocker();
  if (b) return b;
  if (!(await fetchPushKey(token))) return "unavailable";
  return Notification.permission === "granted" && (await subscription()) ? "on" : "off";
}

/** Call from a click: browsers only ask for permission then, so the question comes before anything that waits. */
export async function turnOnPush(getToken: () => Promise<string>, uid: string): Promise<PushState> {
  const b = blocker();
  if (b) return b;
  const answer = await Notification.requestPermission();
  if (answer !== "granted") return answer === "denied" ? "blocked" : "off";
  const token = await getToken();
  const key = await fetchPushKey(token);
  if (!key) return "unavailable";
  await subscribe(token, uid, key);
  return "on";
}

/** Also used when signing out: a signed-out device must not keep receiving alerts. */
export async function turnOffPush(token: string): Promise<void> {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
  const sub = await subscription();
  remember(null);
  if (!sub) return;
  const { endpoint } = sub;
  await sub.unsubscribe(); // first, so alerts stop even when the API cannot be reached (it drops dead subscriptions itself)
  await removePush(token, endpoint);
}

/** Once a day, and after a change of user, while notifications are on: keeps the subscription alive. */
export async function renewPush(getToken: () => Promise<string>, uid: string): Promise<void> {
  if (blocker() || Notification.permission !== "granted" || !(await subscription())) return;
  try {
    const [who, at] = (localStorage.getItem(RENEWED) ?? "").split(":");
    if (who === uid && Date.now() - Number(at) < RENEW_EVERY_MS) return;
  } catch {
    /* renew */
  }
  const token = await getToken();
  const key = await fetchPushKey(token);
  if (key) await subscribe(token, uid, key);
}

export async function testPush(token: string): Promise<void> {
  const sub = await subscription();
  if (!sub) throw new Error("not subscribed");
  await sendTestPush(token, sub.endpoint);
}
