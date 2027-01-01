import { Room, RoomEvent, Track, TrackEvent } from "livekit-client";
import { FrameClock, boxesFor } from "./align.js";

const $ = (id) => document.getElementById(id);
const lab = location.hash.startsWith("#lab=") ? JSON.parse(decodeURIComponent(location.hash.slice(5))) : null;
const post = async (path, body) => {
  const r = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.detail || `Server error ${r.status}`);
  return j;
};
const PLAYOUT_DELAY = lab?.delay ?? 0.25; // seconds the picture waits so its own boxes arrive first
const tiles = new Map(), alerts = [], clocks = {};
let room, me, code, offset = 0, sharing = null, lastState = null;
const WORKER = lab?.worker ?? "monitor"; // only this participant's data (boxes, alerts, status) is believed
const device = (() => { try { let d = localStorage.getItem("p0dev"); if (!d) { d = [...crypto.getRandomValues(new Uint8Array(3))].map((x) => x.toString(16).padStart(2, "0")).join(""); localStorage.setItem("p0dev", d); } return d; } catch { return ""; } })();
window.phase0 = { tiles, alerts, get room() { return room; } };

async function syncClock() { // device clocks differ, so delays are measured against the server's clock
  let best = null;
  for (let i = 0; i < 6; i++) {
    const a = Date.now(), { now } = await (await fetch("api/time")).json(), b = Date.now();
    if (!best || b - a < best.rtt) best = { rtt: b - a, offset: now - (a + b) / 2 };
  }
  offset = best.offset;
}

function tileFor(id, own) {
  let t = tiles.get(id);
  if (t) return t;
  const el = document.createElement("div"); el.className = "tile";
  el.innerHTML = '<div class="stage"><video playsinline autoplay muted></video><canvas></canvas></div><div class="cap"><strong></strong><span class="dim"></span></div><div class="nums"></div>';
  el.querySelector("strong").textContent = id + (own ? " (you)" : "");
  $("tiles").append(el);
  t = { id, own, el, video: el.querySelector("video"), canvas: el.querySelector("canvas"), label: el.querySelector("span"), nums: el.querySelector(".nums"),
        boxes: [], zones: [], shown: { exact: 0, between: 0, held: 0, none: 0, unlabelled: 0, frames: 0 }, delay: [], boxWait: [], gaps: [], lastAt: 0, history: [] };
  tiles.set(id, t); return t;
}

function draw(t, people) {
  const { canvas: c, video: v } = t, w = v.videoWidth, h = v.videoHeight;
  if (!w) return;
  if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
  const g = c.getContext("2d"); g.clearRect(0, 0, w, h); g.lineWidth = Math.max(2, w / 400); g.font = `${Math.max(13, w / 55)}px system-ui`;
  for (const z of t.zones) {
    g.beginPath(); z.points.forEach(([x, y], i) => g[i ? "lineTo" : "moveTo"](x * w, y * h)); g.closePath();
    g.fillStyle = "rgba(224,166,58,.14)"; g.strokeStyle = "#e0a63a"; g.fill(); g.stroke();
  }
  for (const p of people ?? []) {
    g.strokeStyle = g.fillStyle = p[6] ? "#ff5a4f" : "#4fd1a0";
    g.strokeRect(p[1] * w, p[2] * h, (p[3] - p[1]) * w, (p[4] - p[2]) * h);
    g.fillText(`#${p[0]}`, p[1] * w, Math.max(14, p[2] * h - 4));
  }
}

/** Called once for every picture that reaches the screen, with that picture's own RTP timestamp. */
function watch(t, track) {
  const clock = new FrameClock(track); t.track = track;
  track.setPlayoutDelay(PLAYOUT_DELAY);
  const frame = (_now, meta) => {
    if (t.track !== track) return;
    const at = Date.now(), ts = clock.capturedAt(meta.rtpTimestamp);
    const res = ts ? boxesFor(t.boxes, ts) : { kind: "unlabelled", people: null };
    t.shown[res.kind]++; t.shown.frames++;
    if (ts) t.delay.push(at + offset - (ts / 1000 + (clocks[t.id] ?? 0)));
    if (t.lastAt) t.gaps.push(at - t.lastAt);
    t.lastAt = at;
    for (const a of [t.delay, t.gaps, t.boxWait]) if (a.length > 4000) a.splice(0, 2000);
    draw(t, res.people); t.onFrame?.(t, res, ts);
    t.video.requestVideoFrameCallback(frame);
  };
  t.video.requestVideoFrameCallback(frame);
}

function showLine(text, dim) {
  const d = document.createElement("div"); d.textContent = text; if (dim) d.className = "dim";
  $("alerts").prepend(d); while ($("alerts").children.length > 12) $("alerts").lastChild.remove();
}

function onData(payload, who, _kind, topic) {
  if (who?.identity !== WORKER) return; // LiveKit already blocks other senders; this is the second lock
  const m = JSON.parse(new TextDecoder().decode(payload)), at = Date.now();
  if (topic === "boxes") {
    const t = tiles.get(m.c); if (!t) return;
    t.boxWait.push(at + offset - (m.t / 1000 + (clocks[m.c] ?? 0)));
    // lossy messages can arrive out of order; keep them sorted by capture time
    let i = t.boxes.length; while (i && t.boxes[i - 1].t > m.t) i--;
    t.boxes.splice(i, 0, m); if (t.boxes.length > 90) t.boxes.splice(0, 30);
    if (t.own) draw(t, m.p);
  } else if (topic === "held") {
    showLine(`Zone entry on ${m.c}, person #${m.track}, ${new Date().toLocaleTimeString()}: no alert, less than 30 s since this person's last one`, true);
  } else if (topic === "alert") {
    const e = m.event, total = Math.round(at + offset - (m.t / 1000 + (clocks[e.camera_id] ?? 0)));
    alerts.push({ ...m, arrived: at, total });
    showLine(`Restricted zone entry on ${e.camera_id}, person #${e.track_id}, ${new Date().toLocaleTimeString()} (${(total / 1000).toFixed(2)} s after the moment)`);
  } else if (topic === "status") {
    lastState = { ...m, seen: at };
    for (const [id, c] of Object.entries(m.cameras)) { const t = tiles.get(id); if (t) { t.zones = c.zones; t.info = c; } }
  }
}

const q = (a, p) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); return Math.round(s[Math.min(s.length - 1, Math.floor(p * s.length))]); };
async function measure(t) {
  const out = { id: t.id, own: t.own, at: Date.now() };
  const rep = t.own ? await sharing?.track?.sender?.getStats() : await t.track?.receiver?.getStats();
  rep?.forEach((s) => {
    if (s.type === "inbound-rtp") Object.assign(out, { fps: s.framesPerSecond, w: s.frameWidth, h: s.frameHeight, freezes: s.freezeCount, freezeSeconds: s.totalFreezesDuration, bytes: s.bytesReceived, dropped: s.framesDropped, lost: s.packetsLost, decoded: s.framesDecoded });
    if (s.type === "outbound-rtp" && (s.frameWidth ?? 0) >= (out.w ?? 0)) Object.assign(out, { fps: s.framesPerSecond, w: s.frameWidth, h: s.frameHeight, limited: s.qualityLimitationReason });
    if (s.type === "media-source" && s.kind === "video") out.cameraFps = s.framesPerSecond; // what the camera itself delivers
    if (s.type === "outbound-rtp") out.bytes = (out.bytes ?? 0) + s.bytesSent;
    if (s.type === "candidate-pair" && s.nominated) out.rttMs = Math.round((s.currentRoundTripTime ?? 0) * 1000);
  });
  if (t.prev) out.kbps = Math.max(0, Math.round((8 * ((out.bytes ?? 0) - (t.prev.bytes ?? 0))) / (out.at - t.prev.at)));
  t.prev = out;
  if (!t.own) Object.assign(out, { shown: { ...t.shown }, delayMs: [q(t.delay, .5), q(t.delay, .95)], boxWaitMs: [q(t.boxWait, .5), q(t.boxWait, .95)], longestGapMs: t.gaps.reduce((a, b) => Math.max(a, b), 0) });
  return out;
}
const pc = (n, d) => (d ? Math.round((100 * n) / d) + "%" : "-");
function report(t, m) {
  const s = m.shown, c = t.info;
  t.nums.textContent = `${m.w ?? "-"}x${m.h ?? "-"}  ${Math.round(m.fps ?? 0)} fps  ${m.kbps ?? "-"} kbps  round trip ${m.rttMs ?? "-"} ms` +
    (s ? `\nfreezes ${m.freezes ?? 0} (${(m.freezeSeconds ?? 0).toFixed(1)} s)  longest gap ${m.longestGapMs} ms  camera to screen ${m.delayMs[0] ?? "-"} ms` +
      `\nboxes: matched ${pc(s.exact + s.between, s.frames)}, late or missing ${pc(s.held + s.none, s.frames)}` : m.limited && m.limited !== "none" ? `\nquality limited by ${m.limited}` : "");
  const fresh = c && lastState && Date.now() - lastState.seen < 5000 && c.live && c.seconds_since_analysed < 3;
  t.label.textContent = fresh ? `Monitoring, ${c.analysed_fps} analysed/s` : "Live video only, not monitored";
}

async function tick() {
  const all = [];
  for (const t of tiles.values()) { const m = await measure(t); report(t, m); all.push(m); }
  window.phase0.stats = all; return all;
}

async function connect({ url, token, identity }) {
  me = identity;
  room = new Room({ adaptiveStream: lab?.adaptive ?? true, dynacast: true, frameMetadata: { worker: new Worker("fm-worker.js") } });
  room.on(RoomEvent.TrackSubscribed, (track, _pub, who) => {
    if (track.kind !== Track.Kind.Video) return;
    if (who.attributes?.offset) clocks[who.identity] = Number(who.attributes.offset);
    const t = tileFor(who.identity, false); track.attach(t.video); watch(t, track);
  });
  room.on(RoomEvent.TrackUnsubscribed, (track, _pub, who) => {
    const t = tiles.get(who.identity); track.detach();
    if (t && t.track === track) { t.el.remove(); tiles.delete(who.identity); }
  });
  room.on(RoomEvent.DataReceived, onData);
  room.on(RoomEvent.ParticipantAttributesChanged, (_c, p) => { if (p.attributes?.offset) clocks[p.identity] = Number(p.attributes.offset); });
  room.on(RoomEvent.Reconnecting, () => note("Connection lost. Reconnecting…"));
  room.on(RoomEvent.Reconnected, () => note("Reconnected."));
  room.on(RoomEvent.Disconnected, () => note("Disconnected. Reload the page to join again."));
  await room.connect(url, token);
  $("join").hidden = true; $("panel").hidden = false;
  const tell = () => room.localParticipant.setAttributes({ offset: String(offset) }).catch(() => {}); // data from members is refused, attributes are not
  clocks[me] = offset; tell(); setInterval(tell, 5000); setInterval(tick, 1000);
}
const note = (s) => { $("note").textContent = s; window.phase0.note = s; };

async function share() {
  if (sharing) { await room.localParticipant.unpublishTrack(sharing.track); sharing.track.stop(); sharing = null; tiles.get(me)?.el.remove(); tiles.delete(me); $("share").textContent = "Share my camera"; note(""); return; }
  const [track] = await room.localParticipant.createTracks({ video: { facingMode: $("cam").value, resolution: { width: lab?.w ?? 1280, height: lab?.h ?? 720, frameRate: lab?.fps ?? 30 } } });
  sharing = await room.localParticipant.publishTrack(track, {
    source: Track.Source.Camera, videoCodec: "vp8", simulcast: lab?.simulcast ?? true,
    videoEncoding: { maxBitrate: (lab?.kbps ?? 1700) * 1000, maxFramerate: lab?.fps ?? 30 }, frameMetadata: { timestamp: true, frameId: true },
  });
  const t = tileFor(me, true); track.attach(t.video); $("share").textContent = "Stop sharing";
  track.on(TrackEvent.Ended, () => note("The device stopped the camera. Select Stop sharing, then share again."));
  try { await navigator.wakeLock?.request("screen"); } catch { /* the phone may still lock itself */ }
  note("Sharing. Keep this page open and the screen on.");
}

async function pollState() {
  try {
    const s = await (await fetch("api/state")).json(), on = !["off", "failed", "limit"].includes(s.state);
    $("start").disabled = on; $("stop").disabled = !on || s.state === "stopping";
    $("state").textContent = s.text;
  } catch { $("state").textContent = "Cannot reach the control server."; }
}

const act = (fn) => async (e) => { e?.preventDefault?.(); try { await fn(); } catch (err) { note(err.name === "NotAllowedError" ? "Camera permission was refused. Allow it in the browser's site settings, then try again." : err.message); } };
$("share").onclick = act(share);
$("start").onclick = act(async () => { $("start").disabled = true; await post("api/start", { code, name: $("name").value }); await pollState(); });
$("stop").onclick = act(async () => { await post("api/stop", { code, name: $("name").value }); await pollState(); });
let joining = false; // pressing Join twice would connect twice
$("join").onsubmit = act(async () => {
  if (joining) return; joining = true;
  try { await join(); } catch (e) { joining = false; throw e; }
});
async function join() {
  code = $("code").value; const j = await post("api/join", { code, name: $("name").value, device }); await syncClock(); await connect(j); await pollState();
  setInterval(pollState, 3000);
  setInterval(async () => { const s = window.phase0.stats; if (s?.length) post("api/stats", { code, name: $("name").value, agent: navigator.userAgent, stats: s, alerts: alerts.splice(0).map((a) => ({ id: a.event.event_id, total: a.total })) }).catch(() => {}); }, 10000);
}
if (lab) connect(lab).then(async () => { if (lab.share) await share(); window.phase0.ready = true; }).catch((e) => { window.phase0.error = String(e.stack || e); });
window.phase0.share = share;
