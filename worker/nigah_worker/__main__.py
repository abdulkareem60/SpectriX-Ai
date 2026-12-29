"""Run the vision worker.

    python -m nigah_worker --config config/worker.example.toml [--show] [--annotated runtime/annotated.mp4]
                           [--source file|webcam|rtsp] [--video PATH] [--no-realtime] [--max-frames N] [--dry-run]

Ctrl+C stops cleanly: the current frame finishes, queued events get up to 15 s to send, and anything
unsent is saved to the outbox and re-sent on the next start.
"""

import argparse
import contextlib
import json
import logging
import signal
import sys
import threading

from pydantic import ValidationError

from .config import WorkerEnv, load_config
from .events import new_session_id
from .live import DetectionPublisher, EvidenceUploader
from .pipeline import EventLog, run_pipeline
from .preview import PreviewUploader
from .publisher import EventApiClient, EventPublisher, SendResult
from .rules import RestrictedZoneRule
from .sources import SourceError, open_source
from .zone_sync import ZoneApiClient, ZoneSync, ZoneSyncError
from .zones import Zone

log = logging.getLogger("nigah_worker")


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    p = argparse.ArgumentParser(prog="nigah_worker", description="SpectriX Ai restricted-zone vision worker")
    p.add_argument("--config", default="config/worker.example.toml")
    p.add_argument("--source", choices=["file", "webcam", "rtsp", "http"], help="override source.type")
    p.add_argument("--video", help="override source.path (implies --source file)")
    p.add_argument("--webcam-index", type=int, help="override source.device_index (implies --source webcam)")
    p.add_argument("--no-realtime", action="store_true", help="process a file as fast as possible")
    p.add_argument("--show", action="store_true", help="show a live annotated window (press q to stop)")
    p.add_argument("--annotated", help="save an annotated review video to this .mp4 path")
    p.add_argument("--max-frames", type=int, help="stop after N frames (quick checks)")
    p.add_argument("--dry-run", action="store_true", help="detect and log events but do not send them to the API")
    p.add_argument("--no-preview", action="store_true", help="do not send the camera preview even if [preview] enabled = true")
    p.add_argument("-v", "--verbose", action="store_true")
    return p.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    logging.basicConfig(level=logging.DEBUG if args.verbose else logging.INFO,
                        format="%(asctime)s %(levelname)-7s %(name)s: %(message)s", datefmt="%H:%M:%S")
    for noisy in ("httpx", "httpcore"):
        logging.getLogger(noisy).setLevel(logging.WARNING)

    try:
        cfg = load_config(args.config)
    except FileNotFoundError as e:
        log.error("%s", e)
        return 2
    except (ValidationError, ValueError) as e:
        log.error("Invalid config %s:\n%s", args.config, e)
        return 2

    src = cfg.source
    if args.video:
        src = src.model_copy(update={"type": "file", "path": args.video})
    elif args.webcam_index is not None:
        src = src.model_copy(update={"type": "webcam", "device_index": args.webcam_index})
    elif args.source:
        src = src.model_copy(update={"type": args.source})
    if args.no_realtime:
        src = src.model_copy(update={"realtime": False})
    if src.type == "file" and not src.path:
        log.error("source.path is required for a file source")
        return 2

    env = WorkerEnv()
    stop = threading.Event()

    def _on_signal(signum, _frame) -> None:
        if stop.is_set():
            log.warning("Second interrupt: exiting immediately")
            raise SystemExit(130)
        log.info("Stopping (signal %s)...", signum)
        stop.set()

    signal.signal(signal.SIGINT, _on_signal)
    if hasattr(signal, "SIGBREAK"):
        signal.signal(signal.SIGBREAK, _on_signal)  # Ctrl+Break on Windows
    if hasattr(signal, "SIGTERM"):
        signal.signal(signal.SIGTERM, _on_signal)

    try:
        source = open_source(src, stop, http_url=env.nigahsense_http_url or None)
    except SourceError as e:
        log.error("%s", e)
        return 2

    with contextlib.ExitStack() as resources:  # a remote GPU is released on every way out
        return _run(args, cfg, env, source, stop, resources)


def _run(args, cfg, env, source, stop: threading.Event, resources: contextlib.ExitStack) -> int:
    from .detection import OnnxWeaponDetector, YoloPersonTracker

    remote = None
    try:
        d = cfg.detector
        if d.backend == "modal":
            from .modal_gpu import gpu_detector
            from .remote_detection import RemoteDetectionTracker

            log.info("Starting the Modal GPU (camera frames are sent to Modal for detection; limit %g minutes)", d.remote_max_minutes)
            detect, info = resources.enter_context(gpu_detector(d.model, d.remote_regions))
            remote = tracker = RemoteDetectionTracker(
                detect, d.tracker, d.confidence, d.iou, d.image_size, d.remote_in_flight, d.remote_max_fps,
                d.remote_jpeg_quality, max_minutes=d.remote_max_minutes, name=f"{d.model} on Modal {info['gpu']} in {info['region']}")
            resources.callback(remote.close)
        else:
            tracker = YoloPersonTracker(d.model, d.device, d.confidence, d.iou, d.image_size, d.tracker)
    except Exception as e:  # missing/corrupt weights, bad device string, no network, not signed in to Modal
        log.error("Could not load detector %s: %s", cfg.detector.model, e)
        return 2

    weapon_detector = None
    if cfg.weapon_detector.enabled:
        w = cfg.weapon_detector
        try:
            weapon_detector = OnnxWeaponDetector(
                w.model, w.confidence, w.nms_iou, w.image_size
            )
        except Exception as e:
            log.error("Could not load weapon detector %s: %s", w.model, e)
            return 2
        log.info(
            "Weapon detection on: model %s | confidence %.2f | every %d processed frame(s)",
            w.model, w.confidence, w.frame_interval,
        )

    sync: ZoneSync | None = None
    if cfg.camera.zones_source == "api":
        if cfg.zones:
            log.warning("[camera] zones_source = \"api\": the %d [[zones]] block(s) in %s are ignored", len(cfg.zones), args.config)
        try:
            zone_client = ZoneApiClient(env.nigahsense_api_url, env.nigahsense_worker_key.get_secret_value(), env.nigahsense_request_timeout_seconds)
            sync = ZoneSync(zone_client, cfg.camera.id, cfg.output.zones_cache, cfg.camera.zone_poll_seconds, stop)
            zones = sync.initial()
        except (ValueError, ZoneSyncError) as e:
            log.error("%s", e)
            return 2
    else:
        zones = [Zone(z.id, z.name, tuple(z.points)) for z in cfg.zones]
    r = cfg.rule
    rule = RestrictedZoneRule(zones, r.min_score, r.confirm_frames, r.exit_frames, r.track_gap_seconds, r.reentry_cooldown_seconds, r.anchor,
                              r.max_box_area, r.side_cut_area)
    session_id = new_session_id()
    event_log = EventLog(cfg.output.event_log)

    publisher: EventPublisher | None = None
    if args.dry_run:
        def publish(_event: dict) -> None:
            return None
    else:
        try:
            client = EventApiClient(env.nigahsense_api_url, env.nigahsense_worker_key.get_secret_value(), env.nigahsense_request_timeout_seconds)
        except ValueError as e:
            log.error("%s Set it in worker/.env (see worker/.env.example) or use --dry-run.", e)
            return 2

        def on_result(event: dict, res: SendResult) -> None:
            if res.ok:
                log.info("API %s: %s", res.status, json.dumps(res.body))
            event_log.write({"type": "api_result", "event_id": event["event_id"], "ok": res.ok, "status": res.status, "body": res.body, "error": res.error})

        publisher = EventPublisher(client, cfg.output.outbox, max_attempts=env.nigahsense_max_send_attempts, on_result=on_result)
        publisher.start()
        replayed = publisher.replay_outbox()
        if replayed:
            log.info("Re-sending %d event(s) saved by a previous run", replayed)
        publish = publisher.publish

    preview: PreviewUploader | None = None
    pv = cfg.preview
    if pv.enabled and (args.dry_run or args.no_preview):
        log.info("Camera preview off (%s)", "--dry-run" if args.dry_run else "--no-preview")
    elif pv.enabled:
        try:
            preview = PreviewUploader(env.nigahsense_api_url, env.nigahsense_worker_key.get_secret_value(), cfg.camera.id,
                                      pv.interval_seconds, pv.max_width, pv.jpeg_quality,
                                      timeout=min(5.0, env.nigahsense_request_timeout_seconds))
        except ValueError as e:
            log.error("%s Set it in worker/.env, or set [preview] enabled = false.", e)
            return 2
        preview.start()
        log.info("Camera preview on: a %d-px JPEG about every %gs to the API for camera %s",
                 pv.max_width, pv.interval_seconds, cfg.camera.id)

    detections: DetectionPublisher | None = None
    evidence: EvidenceUploader | None = None
    if not args.dry_run:
        key = env.nigahsense_worker_key.get_secret_value()
        try:
            if cfg.live.send_detections:
                detections = DetectionPublisher(env.nigahsense_api_url, key, cfg.camera.id,
                                                timeout=min(2.0, env.nigahsense_request_timeout_seconds))
                detections.start()
                log.info("Sending every analysed frame's boxes to the API for the live view (camera %s)", cfg.camera.id)
            if cfg.evidence.enabled:
                ev = cfg.evidence
                evidence = EvidenceUploader(env.nigahsense_api_url, key, ev.max_width, ev.jpeg_quality, ev.save_dir,
                                            timeout=env.nigahsense_request_timeout_seconds)
                evidence.start()
                log.info("Alert snapshots on: the analysed frame behind each alert is uploaded as evidence")
        except ValueError as e:
            log.error("%s Set it in worker/.env, or turn [live]/[evidence] off.", e)
            return 2

    log.info("Camera %s | source %s | detector %s | zones %s (%s) | session %s%s",
             cfg.camera.id, source.describe, tracker.describe(), [z.id for z in zones],
             f"from API, checked every {cfg.camera.zone_poll_seconds:g}s" if sync else "from config file", session_id, " | DRY RUN" if args.dry_run else "")
    if sync:
        sync.start()

    code = 0
    try:
        stats = run_pipeline(
            remote.stream(source.frames()) if remote else source.frames(), tracker, rule, publish, cfg.camera.id, session_id, stop,
            frame_stride=cfg.detector.frame_stride, event_log=event_log,
            annotated_path=args.annotated or cfg.output.annotated_video, show_window=args.show or cfg.output.show_window,
            fps_hint=lambda: source.fps, max_frames=args.max_frames,
            zone_update=sync.take_update if sync else None, frame_check=sync.check_frame if sync else None,
            preview=preview, detections=detections, evidence=evidence,
            weapon_detector=weapon_detector,
            weapon_frame_interval=cfg.weapon_detector.frame_interval,
        )
        log.info("Done: %d frames read, %d processed in %.1fs, up to %d people at once, %d event(s) emitted",
                 stats.frames_read, stats.frames_processed, stats.seconds, stats.max_people, len(stats.events))
    except SourceError as e:
        log.error("%s", e)
        code = 2
    except RuntimeError as e:  # e.g. the remote GPU session limit: stop and release everything below
        log.error("Stopped: %s", e)
        code = 2
    finally:
        if remote and remote.round_trip_ms:
            rt = sorted(remote.round_trip_ms)
            log.info("Remote detection: %d frames, %d left out, round trip p50 %.0f ms p95 %.0f ms, %.1f MB sent",
                     len(rt), remote.failed, rt[len(rt) // 2], rt[int(len(rt) * 0.95)], remote.sent_bytes / 1e6)
        if hasattr(source, "skipped"):
            log.info("Camera frames received %d, skipped while busy %d (newest frame analysed each time)",
                     source.received, source.skipped)
        if detections:
            detections.close()
            log.info("Live boxes: %d frames sent, %d replaced by a newer one, %d failed", detections.sent, detections.dropped, detections.failed)
        if evidence:
            evidence.close()
            log.info("Alert snapshots: %d uploaded, %d failed", evidence.sent, evidence.failed)
        if preview:
            preview.close()
            log.info("Camera preview: %d sent, %d failed, %d skipped while busy", preview.sent, preview.failed, preview.dropped)
        if sync:
            sync.close()
        if publisher:
            publisher.close()
            log.info("Publisher: %d sent, %d failed or saved to %s", publisher.sent, publisher.failed, cfg.output.outbox)
    return code


if __name__ == "__main__":
    sys.exit(main())
