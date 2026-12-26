"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Camera, Square } from "lucide-react";
import { useAuth } from "@/components/AuthProvider";
import Select from "@/components/Select";
import { quietButton, solidButton } from "@/components/StatePanel";
import { BrowserKeyError, linkThisBrowser, thisBrowserId } from "@/lib/browserKey";
import { type CameraLabel, detectionLabel } from "@/lib/cameraState";
import { LIVE_CAMERAS, liveCamera } from "@/lib/liveControl";
import { CameraStation, clock, type Facing, useStation } from "@/lib/station";
import { useNow } from "@/lib/time";
import StatusChip from "./StatusChip";
import { useSavedZones } from "./useSavedZones";

const LINKED_KEY = "spectrix-camera-station"; // the browser ID this phone got when it was linked here
const CODE_KEY = "spectrix-camera-code"; // a code from the link, kept across signing in

const normalise = (raw: string) => raw.toUpperCase().replace(/[^A-Z0-9]/g, "");
const pretty = (code: string) => (code.length === 10 ? `${code.slice(0, 5)}-${code.slice(5)}` : code);
const readStore = (store: "local" | "session", key: string) => {
  try {
    return (store === "local" ? localStorage : sessionStorage).getItem(key) ?? "";
  } catch {
    return "";
  }
};
const writeStore = (store: "local" | "session", key: string, value: string | null) => {
  try {
    const s = store === "local" ? localStorage : sessionStorage;
    if (value === null) s.removeItem(key);
    else s.setItem(key, value);
  } catch {
    /* private windows may refuse; the flow still works for this visit */
  }
};

/**
 * A phone used as a camera: connect it to the dashboard's monitoring with a one-time code, aim it, Start monitoring,
 * and see whether the dashboard receives it and detection runs. Nothing else of the dashboard is shown here.
 */
export default function CameraScreen() {
  const { state: auth, getToken } = useAuth();
  const [code, setCode] = useState("");
  const [linked, setLinked] = useState<boolean | null>(null);
  const [linkError, setLinkError] = useState("");
  const [linking, setLinking] = useState(false);

  // A code arrives in the address (#K7QPM3HXRT, from the QR code) or was kept while signing in.
  useEffect(() => {
    const take = () => {
      const fromHash = normalise(window.location.hash.slice(1));
      if (fromHash) {
        writeStore("session", CODE_KEY, fromHash);
        history.replaceState(null, "", window.location.pathname);
      }
      setCode(fromHash || readStore("session", CODE_KEY));
    };
    const t = setTimeout(take, 0);
    window.addEventListener("hashchange", take); // a new link opened while this page is already open
    return () => {
      clearTimeout(t);
      window.removeEventListener("hashchange", take);
    };
  }, []);
  useEffect(() => {
    if (auth.status !== "signed-in") return;
    let alive = true;
    void thisBrowserId().then((id) => alive && setLinked(!!id && readStore("local", LINKED_KEY) === id));
    return () => {
      alive = false;
    };
  }, [auth.status]);

  const connect = async () => {
    setLinking(true);
    setLinkError("");
    try {
      await linkThisBrowser(getToken, code);
      writeStore("local", LINKED_KEY, (await thisBrowserId()) ?? "");
      writeStore("session", CODE_KEY, null);
      setCode("");
      setLinked(true);
    } catch (e) {
      setLinkError(e instanceof BrowserKeyError ? e.message : "This phone couldn’t be connected. Try again in a moment.");
    } finally {
      setLinking(false);
    }
  };

  let body: React.ReactNode;
  if (auth.status === "loading" || (auth.status === "signed-in" && linked === null)) body = <p className="text-ui-muted">Loading…</p>;
  else if (auth.status === "config-error") body = <p role="alert">Sign-in isn’t available right now. Contact your administrator.</p>;
  else if (auth.status === "signed-out")
    body = (
      <>
        <h1 className="text-[22px] font-semibold leading-7">Use this phone as a camera</h1>
        <p className="mt-2 text-ui-muted">Sign in first. You’ll come back here{code ? " with your code" : ""}.</p>
        <Link href="/login?next=/camera" className={`${solidButton} mt-5 w-full`}>
          Sign in
        </Link>
      </>
    );
  else if (code)
    body = (
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void connect();
        }}
      >
        <h1 className="text-[22px] font-semibold leading-7">Use this phone as a camera?</h1>
        <p className="mt-2 text-ui-muted">It will send video to the monitoring on the device that showed this code.</p>
        <CodeField value={pretty(code)} onChange={(v) => setCode(normalise(v))} />
        <p className="mt-3 text-[13px] leading-5 text-ui-muted">Only continue if you started this on your own laptop. That device will see this phone’s camera.</p>
        {linkError && (
          <p className="mt-3 text-[13px] text-ui-danger-text" role="alert">
            {linkError}
          </p>
        )}
        <button type="submit" disabled={linking || code.length < 10} className={`${solidButton} mt-5 w-full`}>
          {linking ? "Connecting…" : "Connect"}
        </button>
        <button
          type="button"
          onClick={() => {
            writeStore("session", CODE_KEY, null);
            setCode("");
            setLinkError("");
          }}
          className={`${quietButton} mt-2.5 w-full`}
        >
          Cancel
        </button>
      </form>
    );
  else if (!linked)
    body = (
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void connect();
        }}
      >
        <h1 className="text-[22px] font-semibold leading-7">Use this phone as a camera</h1>
        <p className="mt-2 text-ui-muted">On your laptop’s dashboard, select Add a phone. Then scan the QR code, or enter the code here.</p>
        <CodeField value={code} onChange={(v) => setCode(normalise(v))} />
        {linkError && (
          <p className="mt-3 text-[13px] text-ui-danger-text" role="alert">
            {linkError}
          </p>
        )}
        <button type="submit" disabled={linking || code.length < 10} className={`${solidButton} mt-5 w-full`}>
          Connect
        </button>
      </form>
    );
  else body = <Station getToken={getToken} />;

  return (
    <main className="console min-h-dvh bg-ui-page px-4 pb-8 pt-5 text-sm text-ui-text">
      <div className="mx-auto max-w-[460px]">
        <p className="mb-5 flex items-center justify-between text-xs text-ui-muted">
          <span className="font-semibold text-ui-text">SpectriX camera</span>
          <Link href="/dashboard" className="underline">
            Open the full dashboard
          </Link>
        </p>
        {body}
      </div>
    </main>
  );
}

function CodeField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <label className="mt-4 block">
      <span className="mb-1.5 block text-xs text-ui-muted">Code from the laptop</span>
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder="XXXXX-XXXXX"
        autoComplete="one-time-code"
        autoCapitalize="characters"
        spellCheck={false}
        inputMode="text"
        className="h-12 w-full rounded-md border border-ui-line bg-ui-panel px-3 font-mono text-base tracking-[.08em]"
      />
    </label>
  );
}

// ---------------------------------------------------------------- the camera itself
function Station({ getToken }: { getToken: () => Promise<string> }) {
  const [station] = useState(() => new CameraStation(getToken));
  const view = useStation(station);
  const now = useNow();
  const [camera, setCamera] = useState(LIVE_CAMERAS.find((c) => c.id !== LIVE_CAMERAS[0]?.id)?.id ?? LIVE_CAMERAS[0]?.id ?? "");
  const [facing, setFacing] = useState<Facing>("environment");
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const preview = useRef<HTMLVideoElement>(null);
  useEffect(() => () => station.dispose(), [station]);
  useEffect(() => {
    const v = preview.current;
    const track = view.track;
    if (!v || !track) return;
    track.attach(v);
    return () => {
      track.detach(v);
    };
  }, [view.track]);

  const on = station.on;
  const working = station.busy;
  const name = liveCamera(view.camera || camera)?.name ?? (view.camera || camera);
  const saved = useSavedZones(on && view.camera ? [view.camera] : [])[view.camera];
  const enabledZones = saved?.phase === "ready" ? saved.zones.filter((z) => z.enabled) : null;
  const label: CameraLabel =
    view.phase === "live"
      ? detectionLabel(view.detection, view.startingSince, now)
      : view.phase === "paused"
        ? { tone: "warn", text: "Paused", detail: view.message, attention: true }
        : view.phase === "reconnecting"
          ? { tone: "warn", text: "Reconnecting…", detail: view.message, attention: true }
          : working
            ? { tone: "busy", text: view.message || "Starting…", detail: "", attention: false }
            : view.phase === "error"
              ? { tone: "bad", text: "Camera stopped", detail: view.message, attention: true }
              : view.phase === "stopped"
                ? { tone: "off", text: view.stoppedRemotely ? "Stopped from the dashboard" : "Camera off", detail: view.message, attention: false }
                : { tone: "off", text: "Not monitoring", detail: "", attention: false };

  const start = () => {
    setStartedAt(Date.now());
    void station.start(camera, facing);
  };

  return (
    <div>
      <div className="flex items-center justify-between gap-3">
        <h1 className="text-[20px] font-semibold leading-7">{on ? `Monitoring · ${name}` : name}</h1>
      </div>
      <p className="mt-1.5" role="status" data-testid="station-state">
        <StatusChip tone={label.tone}>{label.text}</StatusChip>
      </p>
      {label.detail && (
        <p className={`mt-1.5 text-[13px] leading-5 ${view.phase === "error" ? "text-ui-danger-text" : "text-ui-muted"}`} role={view.phase === "error" ? "alert" : undefined}>
          {label.detail}
        </p>
      )}

      <div className="relative mt-3 overflow-hidden rounded-lg bg-black">
        <video ref={preview} playsInline autoPlay muted className="block aspect-[3/4] w-full object-cover" aria-label="What this phone’s camera sends" />
        {!view.track && (
          <p className="absolute inset-0 grid place-items-center px-6 text-center text-[13px] text-slate-300">
            {view.phase === "stopped" || view.phase === "error" ? "Camera off." : "The camera picture appears here after you allow the camera."}
          </p>
        )}
        {on && view.phase === "live" && (
          <span className="absolute bottom-2 left-2 rounded bg-black/70 px-2 py-1 text-xs text-white">Seen on your dashboard as {name}</span>
        )}
      </div>

      {on ? (
        <>
          <p className="mt-3 text-[13px] text-ui-muted">
            {startedAt ? `Started ${clock(startedAt)}` : ""}
            {view.endsAt ? ` · stops by ${clock(view.endsAt)}` : ""}
            {view.peopleInView !== null ? ` · ${view.peopleInView} in view` : ""}
          </p>
          {enabledZones && (
            <p className={`mt-1.5 text-[13px] leading-5 ${enabledZones.length ? "text-ui-muted" : "text-ui-warn"}`} data-testid="station-zone">
              {enabledZones.length
                ? `Restricted zone: ${enabledZones.map((z) => z.name).join(", ")}. Entries raise alerts on your dashboard.`
                : "No restricted zone for this camera, so nobody is alerted for entering an area. Draw one on your dashboard."}
            </p>
          )}
          <button type="button" onClick={() => void station.stop()} className={`${quietButton} mt-4 w-full`} data-testid="station-stop">
            <Square size={14} /> Stop
          </button>
          <p className="mt-3 text-xs text-ui-muted">Alerts and video show on your dashboard. Keep this page open with the screen on.</p>
        </>
      ) : (
        <>
          <div className="mt-4 grid grid-cols-2 gap-2.5">
            <Select label="Camera name" labelled value={camera} onChange={setCamera} disabled={working}>
              {LIVE_CAMERAS.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </Select>
            <Select label="Lens" labelled value={facing} onChange={setFacing} disabled={working}>
              <option value="environment">Back camera</option>
              <option value="user">Front camera</option>
            </Select>
          </div>
          <button type="button" onClick={start} disabled={working || !camera} className={`${solidButton} mt-4 w-full`} data-testid="station-start">
            <Camera size={15} /> {view.phase === "stopped" || view.phase === "error" ? "Start monitoring again" : "Start monitoring"}
          </button>
          <p className="mt-3 text-[13px] leading-5 text-ui-muted">Your browser will ask to use the camera. Choose Allow.</p>
          <p className="mt-1.5 text-[13px] leading-5 text-ui-muted">Plug in the phone and keep this page open. The screen stays on while monitoring.</p>
        </>
      )}
      {on && view.phase === "live" && ["off", "failed", "busy"].includes(view.detection) && (
        <button type="button" onClick={() => void station.ensureDetection()} className={`${quietButton} mt-2.5 w-full`}>
          {view.detection === "off" ? "Resume detection" : "Try detection again"}
        </button>
      )}
    </div>
  );
}
