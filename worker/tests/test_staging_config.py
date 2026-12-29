"""The shared-staging worker config must stay loadable and match what the staging docs and scripts expect."""

from pathlib import Path

from nigah_worker.config import load_config

WORKER = Path(__file__).resolve().parents[1]


def test_staging_example_config_loads_in_api_mode_with_the_staging_camera() -> None:
    cfg = load_config(WORKER / "config" / "staging.example.toml")
    assert cfg.camera.id == "cam-staging"  # the starter-zone script and NEXT_PUBLIC_PREVIEW_CAMERA_ID use this ID
    assert cfg.camera.zones_source == "api"
    assert cfg.zones == []  # zones come from the API, not the file
    assert cfg.camera.zone_poll_seconds >= 30  # every check reads Firestore: keep it gentle on the free plan
    assert cfg.preview.enabled is True
    assert cfg.source.type == "webcam"
    assert cfg.live.send_detections is True
    assert cfg.evidence.enabled is True
    assert cfg.detector.backend == "local"  # the paid GPU stays opt-in
