// This browser profile's own key: what keeps one profile's monitoring data private from another profile signed in
// with the same login (docs/proposals/member-accounts.md).
//
// The key pair is made here with WebCrypto. The private key is NOT extractable: no script, extension or copy of the
// site data can read it out, it can only be used to sign inside this profile. It is kept in IndexedDB. Each API
// request carries a short proof signed with it (X-Browser-Proof) for that exact method and path, valid about a minute
// and only once.
//
// Signing out keeps the key, so signing in again in this profile shows the same data. The recovery code, shown once,
// moves the data to another browser if this profile is lost or its site data is cleared.

import { useSyncExternalStore } from "react";
import { API_BASE_URL } from "./config";

export const PROOF_HEADER = "X-Browser-Proof";

type PublicJwk = { kty: "EC"; crv: "P-256"; x: string; y: string };
interface Stored {
  privateKey: CryptoKey;
  jwk: PublicJwk;
  browserId: string | null;
  /** A recovery code not yet confirmed as saved. Kept only until the person confirms. */
  pendingCode: string | null;
}

const DB_NAME = "spectrix-browser";
const STORE = "keys";
const KEY = "current";

/** Server time minus this computer's time, in seconds. Corrected when the API says a proof was out of time. */
let skewSeconds = 0;
let memory: Stored | null = null; // used when IndexedDB is not available (for example some private windows)
let loading: Promise<Stored> | null = null;

// ------------------------------------------------------------------ storage
function openDb(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function readStored(): Promise<Stored | null> {
  const db = await openDb();
  if (!db) return memory;
  return new Promise((resolve) => {
    const req = db.transaction(STORE, "readonly").objectStore(STORE).get(KEY);
    req.onsuccess = () => resolve((req.result as Stored | undefined) ?? null);
    req.onerror = () => resolve(memory);
  });
}

async function writeStored(value: Stored | null): Promise<void> {
  memory = value;
  const db = await openDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    const tx = db.transaction(STORE, "readwrite");
    if (value) tx.objectStore(STORE).put(value, KEY);
    else tx.objectStore(STORE).delete(KEY);
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
  });
}

// ------------------------------------------------------------------ signing
const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const b64json = (value: unknown) => b64url(new TextEncoder().encode(JSON.stringify(value)));

async function newKey(): Promise<Stored> {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  const { x, y } = await crypto.subtle.exportKey("jwk", pair.publicKey);
  return { privateKey: pair.privateKey, jwk: { kty: "EC", crv: "P-256", x: x!, y: y! }, browserId: null, pendingCode: null };
}

async function sign(stored: Stored, method: string, path: string, withJwk: boolean): Promise<string> {
  const header = { alg: "ES256", typ: "spx-proof", ...(withJwk ? { jwk: stored.jwk } : { kid: stored.browserId }) };
  const jti = b64url(crypto.getRandomValues(new Uint8Array(16)));
  const payload = { m: method.toUpperCase(), p: path, t: Math.floor(Date.now() / 1000 + skewSeconds), j: jti };
  const input = `${b64json(header)}.${b64json(payload)}`;
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, stored.privateKey, new TextEncoder().encode(input));
  return `${input}.${b64url(new Uint8Array(sig))}`; // WebCrypto gives r||s, which is what ES256 uses
}

/** The path the API sees for a URL (what the proof covers): percent-encoded, without the query. */
const pathOf = (url: string) => new URL(url, "http://x").pathname;

// ------------------------------------------------------------------ recovery code shown once
const listeners = new Set<() => void>();
let shownCode: string | null = null;
function setShownCode(code: string | null) {
  shownCode = code;
  listeners.forEach((l) => l());
}

/** The recovery code to show (until the person confirms they saved it), or null. */
export function usePendingRecoveryCode(): string | null {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => shownCode,
    () => null,
  );
}

/** The person saved the code: forget it here. Only its hash is on the server. */
export async function confirmRecoveryCodeSaved(): Promise<void> {
  const stored = await readStored();
  if (stored) await writeStored({ ...stored, pendingCode: null });
  setShownCode(null);
}

// ------------------------------------------------------------------ registration
type Body = { browser_id?: string; recovery_code?: string | null; error?: { code?: string; message?: string; details?: { server_time?: number } } };

async function post(path: string, token: string, proof: string, json?: unknown): Promise<{ status: number; body: Body }> {
  const res = await fetch(`${API_BASE_URL}${path}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, [PROOF_HEADER]: proof, ...(json === undefined ? {} : { "Content-Type": "application/json" }) },
    body: json === undefined ? undefined : JSON.stringify(json),
    cache: "no-store",
  });
  return { status: res.status, body: ((await res.json().catch(() => ({}))) as Body) ?? {} };
}

/** Learns the server's time from a "proof out of time" answer. Returns true if the request is worth one retry. */
function correctClock(body: Body): boolean {
  const serverTime = body.error?.details?.server_time;
  if (body.error?.code !== "browser_proof_expired" || typeof serverTime !== "number") return false;
  skewSeconds = serverTime - Date.now() / 1000;
  return true;
}

export class BrowserKeyError extends Error {
  constructor(message: string, public readonly code?: string) {
    super(message);
    this.name = "BrowserKeyError";
  }
}

async function register(stored: Stored, getToken: () => Promise<string>): Promise<Stored> {
  const path = "/v1/browsers";
  for (let attempt = 0; attempt < 2; attempt++) {
    const { status, body } = await post(path, await getToken(), await sign(stored, "POST", pathOf(`${API_BASE_URL}${path}`), true), { public_key: stored.jwk });
    if (status === 200 && typeof body.browser_id === "string") {
      const next = { ...stored, browserId: body.browser_id, pendingCode: body.recovery_code ?? stored.pendingCode };
      await writeStored(next);
      if (next.pendingCode) setShownCode(next.pendingCode);
      return next;
    }
    if (body.error?.code === "browser_forgotten") return register(await newKey(), getToken); // this key was stopped: start fresh
    if (!(attempt === 0 && correctClock(body))) {
      throw new BrowserKeyError(body.error?.message ?? "This browser couldn’t be set up. Reload the page to try again.", body.error?.code);
    }
  }
  throw new BrowserKeyError("This browser couldn’t be set up. Check this computer’s clock and reload the page.");
}

/** This browser's registered key, setting it up the first time (one request at a time). */
function ensure(getToken: () => Promise<string>): Promise<Stored> {
  if (!loading) {
    loading = (async () => {
      const stored = (await readStored()) ?? (await newKey());
      if (stored.pendingCode) setShownCode(stored.pendingCode);
      return stored.browserId ? stored : register(stored, getToken);
    })();
    loading.catch(() => (loading = null));
  }
  return loading;
}

/** Sets up this browser's key now (after signing in), so its recovery code is shown early. */
export const setUpBrowser = (getToken: () => Promise<string>) => ensure(getToken).then(() => undefined);

/** The X-Browser-Proof value for one request to `url` (a full API URL). */
export async function browserProof(getToken: () => Promise<string>, method: string, url: string): Promise<string> {
  return sign(await ensure(getToken), method, pathOf(url), false);
}

/**
 * After an API 401, decides whether one retry can succeed: a proof out of time (fix the clock), or a key the API
 * no longer knows (set this browser up again; its earlier data stays with the recovery code).
 */
export async function recoverFromProofError(body: unknown): Promise<boolean> {
  const b = (body ?? {}) as Body;
  if (correctClock(b)) return true;
  if (b.error?.code === "browser_not_registered" || b.error?.code === "browser_forgotten") {
    await writeStored(null);
    loading = null;
    return true;
  }
  return false;
}

// ------------------------------------------------------------------ settings: forget and recover
/** Stops this browser's key on the server and deletes it here. Its data then shows again only with the recovery code. */
export async function forgetThisBrowser(token: string): Promise<void> {
  const stored = await readStored();
  if (stored?.browserId && token) {
    const path = "/v1/browsers/forget";
    await post(path, token, await sign(stored, "POST", pathOf(`${API_BASE_URL}${path}`), false)).catch(() => undefined);
  }
  await writeStored(null);
  loading = null;
  setShownCode(null);
}

/**
 * Moves the data of a recovery code to this browser, with a new key. The code then stops working and a NEW code is
 * shown. Whatever this browser had before stays with its own recovery code.
 */
export async function restoreWithRecoveryCode(getToken: () => Promise<string>, code: string): Promise<void> {
  const stored = await newKey();
  const path = "/v1/browsers/recover";
  for (let attempt = 0; attempt < 2; attempt++) {
    const proof = await sign(stored, "POST", pathOf(`${API_BASE_URL}${path}`), true);
    const { status, body } = await post(path, await getToken(), proof, { public_key: stored.jwk, recovery_code: code.trim() });
    if (status === 200 && typeof body.browser_id === "string" && body.recovery_code) {
      await writeStored({ ...stored, browserId: body.browser_id, pendingCode: body.recovery_code });
      loading = null;
      setShownCode(body.recovery_code);
      return;
    }
    if (attempt === 0 && correctClock(body)) continue;
    if (status === 400 || status === 422) throw new BrowserKeyError("That recovery code isn’t valid. Check it and try again.", body.error?.code);
    if (status === 429) throw new BrowserKeyError("Too many tries. Wait a moment and try again.");
    throw new BrowserKeyError(body.error?.message ?? "The data couldn’t be restored. Try again in a moment.", body.error?.code);
  }
}

/**
 * Makes this device share the monitoring of the device that showed `code` (a phone next to the laptop that watches
 * it): a NEW key is made here and added to that owner. Nothing stops working on the other device. Whatever this device
 * monitored before stays with its own recovery code.
 */
export async function linkThisBrowser(getToken: () => Promise<string>, code: string): Promise<void> {
  const stored = await newKey();
  const path = "/v1/browsers/link";
  for (let attempt = 0; attempt < 2; attempt++) {
    const proof = await sign(stored, "POST", pathOf(`${API_BASE_URL}${path}`), true);
    const { status, body } = await post(path, await getToken(), proof, { public_key: stored.jwk, link_code: code.trim(), label: "Linked device" });
    if (status === 200 && typeof body.browser_id === "string") {
      await writeStored({ ...stored, browserId: body.browser_id, pendingCode: null });
      loading = null;
      setShownCode(null);
      return;
    }
    if (attempt === 0 && correctClock(body)) continue;
    if (status === 400 || status === 422) throw new BrowserKeyError("That device code isn’t valid or has expired. Make a new one on the other device.", body.error?.code);
    if (status === 429) throw new BrowserKeyError("Too many tries. Wait a moment and try again.");
    throw new BrowserKeyError(body.error?.message ?? "This device couldn’t be linked. Try again in a moment.", body.error?.code);
  }
}

/** A short, readable form of this browser's ID for Settings (or null before it is set up). */
export async function thisBrowserId(): Promise<string | null> {
  return (await readStored())?.browserId ?? null;
}
