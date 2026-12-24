"use client";

import { useEffect, useState } from "react";
import { useAuth } from "@/components/AuthProvider";
import type { Incident } from "@/types/incident";
import { browserProof, PROOF_HEADER, recoverFromProofError } from "./browserKey";
import { API_BASE_URL } from "./config";

/** One person in an analysed frame. Box corners are fractions of the frame (0..1): x1, y1, x2, y2. */
export interface DetectedPerson {
  track_id: number;
  box: [number, number, number, number];
  score: number;
  in_zone: boolean;
}

/** A restricted zone the worker is enforcing. Points are fractions of the frame (0..1). */
export interface ActiveZone {
  id: string;
  name: string;
  points: [number, number][];
}

/** What the worker found in one analysed frame (relayed by the API as it happens). */
export interface DetectionFrame {
  camera_id: string;
  frame_index: number;
  captured_at: string; // when the worker received the frame (worker clock)
  analysed_at: string;
  width: number;
  height: number;
  people: DetectedPerson[];
  zones?: ActiveZone[];
  server_time: string;
}

export interface IncidentPush {
  /** "created" and "merged" come from the worker; the others are steps of the response (services/response.py). */
  outcome: "created" | "merged" | "notified" | "acknowledged" | "resolved" | "escalated" | "located" | "monitoring_restored" | "delivered" | "drill";
  event_id: string;
  incident: Incident;
  server_time: string;
}

export type StreamStatus = "connecting" | "open" | "retrying" | "stopped";

type Handler<T> = (message: T, receivedAtMs: number) => void;

/** Wall-clock milliseconds with sub-millisecond resolution (same time base as performance.timeOrigin). */
export const nowMs = (): number => performance.timeOrigin + performance.now();

/**
 * One Server-Sent Events connection to GET /v1/stream for the signed-in operator. It uses fetch() rather than
 * EventSource so the ID token can go in the Authorization header (never in the URL). It reconnects with backoff;
 * listeners of "open" should re-read anything they show, since messages sent while disconnected are not replayed.
 */
export class LiveStream {
  private incidentHandlers = new Set<Handler<IncidentPush>>();
  private detectionHandlers = new Set<Handler<DetectionFrame>>();
  private identityHandlers = new Set<Handler<{ incident_id: string }>>();
  private monitoringHandlers = new Set<Handler<{ camera_id: string | null; state: string }>>();
  private statusHandlers = new Set<(s: StreamStatus) => void>();
  private controller: AbortController | null = null;
  private stopped = false;
  status: StreamStatus = "connecting";

  constructor(
    private readonly getToken: () => Promise<string>,
    private readonly cameras: string[],
  ) {}

  onIncident(h: Handler<IncidentPush>): () => void {
    this.incidentHandlers.add(h);
    return () => this.incidentHandlers.delete(h);
  }

  /** A check-in result arrived for an incident (the alert itself came earlier, as `incident`). */
  onIdentity(h: Handler<{ incident_id: string }>): () => void {
    this.identityHandlers.add(h);
    return () => this.identityHandlers.delete(h);
  }

  /** A camera started or stopped being watched. */
  onMonitoring(h: Handler<{ camera_id: string | null; state: string }>): () => void {
    this.monitoringHandlers.add(h);
    return () => this.monitoringHandlers.delete(h);
  }

  onDetections(h: Handler<DetectionFrame>): () => void {
    this.detectionHandlers.add(h);
    return () => this.detectionHandlers.delete(h);
  }

  onStatus(h: (s: StreamStatus) => void): () => void {
    this.statusHandlers.add(h);
    return () => this.statusHandlers.delete(h);
  }

  start(): void {
    void this.run();
  }

  stop(): void {
    this.stopped = true;
    this.controller?.abort();
    this.setStatus("stopped");
  }

  private setStatus(s: StreamStatus) {
    this.status = s;
    this.statusHandlers.forEach((h) => h(s));
  }

  private async run() {
    let failures = 0;
    while (!this.stopped) {
      this.setStatus(failures ? "retrying" : "connecting");
      try {
        const token = await this.getToken();
        this.controller = new AbortController();
        const qs = this.cameras.length ? `?cameras=${this.cameras.map(encodeURIComponent).join(",")}` : "";
        const url = `${API_BASE_URL}/v1/stream${qs}`;
        const proof = await browserProof(async () => token, "GET", url);
        const res = await fetch(url, {
          headers: { Authorization: `Bearer ${token}`, Accept: "text/event-stream", [PROOF_HEADER]: proof },
          cache: "no-store",
          signal: this.controller.signal,
        });
        if (res.status === 401) await recoverFromProofError(await res.json().catch(() => undefined));
        if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
        failures = 0;
        this.setStatus("open");
        await this.read(res.body);
      } catch {
        if (this.stopped) return;
      }
      if (this.stopped) return;
      failures += 1;
      const wait = Math.min(30_000, 1000 * 2 ** Math.min(failures - 1, 5)) * (0.75 + Math.random() * 0.5);
      await new Promise((r) => setTimeout(r, wait));
    }
  }

  private async read(body: ReadableStream<Uint8Array>) {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n");
      let sep: number;
      while ((sep = buffer.indexOf("\n\n")) >= 0) {
        const block = buffer.slice(0, sep);
        buffer = buffer.slice(sep + 2);
        this.dispatch(block, nowMs());
      }
    }
  }

  private dispatch(block: string, receivedAt: number) {
    let event = "message";
    const data: string[] = [];
    for (const line of block.split("\n")) {
      if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) data.push(line.slice(5).trimStart());
    }
    if (!data.length) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(data.join("\n"));
    } catch {
      return;
    }
    if (event === "incident") this.incidentHandlers.forEach((h) => h(parsed as IncidentPush, receivedAt));
    else if (event === "identity") this.identityHandlers.forEach((h) => h(parsed as { incident_id: string }, receivedAt));
    else if (event === "monitoring") this.monitoringHandlers.forEach((h) => h(parsed as { camera_id: string | null; state: string }, receivedAt));
    else if (event === "detections") this.detectionHandlers.forEach((h) => h(parsed as DetectionFrame, receivedAt));
  }
}

/**
 * Opens one live stream for the page while an operator is signed in, and closes it on sign-out or unmount.
 * Returns null until it exists.
 */
export function useLiveStream(cameras: string[]): LiveStream | null {
  const { state: auth, getToken } = useAuth();
  const [stream, setStream] = useState<LiveStream | null>(null);
  const key = cameras.join(",");
  const uid = auth.status === "signed-in" ? auth.user.uid : null;

  useEffect(() => {
    if (!uid || !API_BASE_URL) return;
    const s = new LiveStream(getToken, key ? key.split(",") : []);
    s.start();
    queueMicrotask(() => setStream(s));
    return () => {
      s.stop();
      setStream(null);
    };
    // getToken is stable for a signed-in user; key/uid capture the inputs that matter.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uid, key]);

  return stream;
}

/** The stream's connection state, for showing "live" vs "reconnecting". */
export function useStreamStatus(stream: LiveStream | null): StreamStatus {
  const [status, setStatus] = useState<StreamStatus>("connecting");
  useEffect(() => {
    if (!stream) return;
    queueMicrotask(() => setStatus(stream.status));
    return stream.onStatus(setStatus);
  }, [stream]);
  return stream ? status : "connecting";
}

/** Measurement log, only when the page is opened with ?measure=1 (used to verify delays and alignment). */
export interface MeasureLog {
  frames: { receive: number; presented: number; expected: number; rtp?: number; mediaTime: number; presentedFrames: number }[];
  detections: { captured: number; analysed: number; server: number; received: number; people: number; frame_index: number }[];
  incidents: { received: number; server: number; occurred: number; outcome: string; id: string; shown?: number }[];
  draws: { t: number; state: string; boxes: number; ageMs: number }[];
}

export function measureLog(): MeasureLog | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as { __spectrix?: MeasureLog };
  if (!w.__spectrix && new URLSearchParams(window.location.search).get("measure") === "1") {
    w.__spectrix = { frames: [], detections: [], incidents: [], draws: [] };
  }
  return w.__spectrix ?? null;
}

export function pushBounded<T>(list: T[], item: T, max = 40_000) {
  list.push(item);
  if (list.length > max) list.splice(0, list.length - max);
}
