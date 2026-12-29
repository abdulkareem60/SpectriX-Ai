"""Application settings, read from environment variables (or backend/.env in development)."""

import os
import re
from functools import lru_cache
from typing import Literal

from pydantic import Field, SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    app_env: Literal["development", "test", "production"] = "development"
    firebase_project_id: str = Field(default="demo-nigahsense", min_length=1)

    # "firestore" for real use (cloud or emulator); "memory" only for quick local experiments and tests.
    storage_backend: Literal["firestore", "memory"] = "firestore"

    # Put before every collection name, for example "staging_". Two servers on one Firebase project must not share
    # collections when one of them runs an older version: that version does not know that incidents are private.
    firestore_collection_prefix: str = Field(default="", pattern=r"^([a-z][a-z0-9]{0,18}_)?$")

    # Shared secrets accepted in the X-Worker-Key header. Comma-separated so keys can be rotated.
    # Empty means event ingestion is disabled.
    worker_api_keys: SecretStr = SecretStr("")

    # Firebase custom-claim roles allowed to use operator endpoints.
    operator_roles: str = "operator,supervisor,admin"

    # Roles allowed to create or change zones (must also be operator roles). Everyone in OPERATOR_ROLES can read zones.
    zone_editor_roles: str = "supervisor,admin"
    # Registered People face matching: a folder with the YuNet and SFace ONNX files (not in the repository; see
    # app/services/faces.py). Empty: enrolment is off, and every alert still works.
    face_model_dir: str = ""
    # Only people marked as authorised test identities can be registered (true until real enrolment is approved:
    # consent text, DPIA, accuracy at the real camera). Set PEOPLE_TEST_IDENTITIES_ONLY=false to lift it.
    people_test_identities_only: bool = True

    # Reject events whose occurred_at is further in the future than this (clock-skew allowance).
    max_future_skew_seconds: int = Field(default=300, ge=0)

    cors_origins: str = "http://localhost:3000"

    # Live video per camera, played in the dashboard with WebRTC (WHEP) from a relay such as MediaMTX:
    # "cam-phone=http://127.0.0.1:8889/cam-phone/whep,cam-2=https://...". Only the relay's address goes to the
    # browser, never the camera's own URL or password. Cameras without an entry fall back to the JPEG preview.
    camera_live_urls: str = ""

    # Notifications on phones and laptops (Web Push). Empty: the feature is off and the dashboard says so.
    # Create a key with scripts/make_push_key.py. Changing it ends every existing subscription.
    vapid_private_key: SecretStr = SecretStr("")
    # Who push services can contact about this sender: an https address or mailto:. No personal address is needed.
    vapid_subject: str = "https://spectrixai.vercel.app"

    # Private live monitoring: the internal GPU runner on Modal (live/app.py). The API is the only caller: it checks
    # the browser that owns a session, then asks the runner to start or stop the GPU or to make a LiveKit pass.
    # Empty: live monitoring is off on this server.
    live_runner_url: str = ""
    live_runner_key: SecretStr = SecretStr("")

    # New browser keys accepted per day (the shared login is open to everyone who has its password).
    browser_registrations_per_day: int = Field(default=50, ge=1)
    # A session's ingest token keeps working this long after the session stops, for snapshots still uploading.
    session_end_grace_seconds: int = Field(default=60, ge=0, le=600)

    # Local development only. Google/Firebase SDKs read these from the process environment.
    firestore_emulator_host: str = ""
    firebase_auth_emulator_host: str = ""

    def export_emulator_env(self) -> None:
        if self.app_env == "production" and (self.firestore_emulator_host or self.firebase_auth_emulator_host):
            raise RuntimeError("Emulator hosts must not be set when APP_ENV=production.")
        if self.firestore_emulator_host:
            os.environ.setdefault("FIRESTORE_EMULATOR_HOST", self.firestore_emulator_host)
        if self.firebase_auth_emulator_host:
            os.environ.setdefault("FIREBASE_AUTH_EMULATOR_HOST", self.firebase_auth_emulator_host)

    def worker_keys(self) -> list[str]:
        return [k.strip() for k in self.worker_api_keys.get_secret_value().split(",") if k.strip()]

    def operator_role_set(self) -> frozenset[str]:
        return frozenset(r.strip() for r in self.operator_roles.split(",") if r.strip())

    def zone_editor_role_set(self) -> frozenset[str]:
        return frozenset(r.strip() for r in self.zone_editor_roles.split(",") if r.strip()) & self.operator_role_set()

    def cors_origin_list(self) -> list[str]:
        return [o.strip() for o in self.cors_origins.split(",") if o.strip()]

    def camera_live_url_map(self) -> dict[str, str]:
        out: dict[str, str] = {}
        for item in self.camera_live_urls.split(","):
            camera_id, sep, url = item.strip().partition("=")
            if not sep:
                continue
            camera_id, url = camera_id.strip(), url.strip()
            if not re.fullmatch(r"[a-z0-9][a-z0-9_-]{0,63}", camera_id) or not url.startswith(("http://", "https://")) or "@" in url:
                raise ValueError(f"CAMERA_LIVE_URLS entry for {camera_id!r} must be <camera_id>=http(s)://<relay>/... without credentials")
            out[camera_id] = url
        return out


@lru_cache
def get_settings() -> Settings:
    settings = Settings()
    settings.export_emulator_env()
    return settings
