"""Save the starter restricted zone for the staging camera through the API, as the shared Supervisor login.

Run this BEFORE starting the worker in API mode: a worker that starts with no zones raises no alerts.

    $env:STAGING_PASSWORD = "<shared login password>"      # or leave it unset to be asked
    .venv\\Scripts\\python scripts\\put_staging_zone.py `
        --api-url https://<api>.onrender.com --web-api-key <Firebase web apiKey> --email <login-email> `
        --referer https://<project>.vercel.app/

It wakes the API first (Render Free sleeps after 15 minutes idle and needs about a minute), signs in with
Firebase, then saves the zone. If the zone already exists it saves the next version, so running it again is
safe. The default zone is the right half of the picture on a 640x480 camera; pass --width and --height if
the worker analyses a different frame size, because the zone is stored as fractions of that frame.

--referer is only needed when the Firebase browser API key is restricted to your website's address (the
plan recommends that): the sign-in request must then carry that address.

With FIREBASE_AUTH_EMULATOR_HOST set, it signs in to the local Auth emulator instead (for rehearsals).
"""

import argparse
import getpass
import json
import os
import sys
import time
import urllib.error
import urllib.request
from datetime import UTC, datetime

DEFAULT_CAMERA = "cam-staging"
DEFAULT_ZONE = "zone-staging-right"
DEFAULT_POINTS = [(0.50, 0.00), (1.00, 0.00), (1.00, 1.00), (0.50, 1.00)]  # right half of the view
WAKE_SECONDS = 150  # Render Free: about a minute to wake, plus margin


def build_zone(camera_id: str, zone_id: str, version: int, width: int, height: int, now: datetime,
               name: str = "Restricted: right half of the view", points=None) -> dict:
    """The zone v1 body (contracts/zone.v1.schema.json) for PUT /v1/cameras/{camera}/zones/{zone}."""
    pts = DEFAULT_POINTS if points is None else points
    return {
        "schema_version": "1.0",
        "camera_id": camera_id,
        "zone_id": zone_id,
        "name": name,
        "kind": "restricted",
        "enabled": True,
        "version": version,
        "points": [{"x": float(x), "y": float(y)} for x, y in pts],
        "reference_frame": {"width": width, "height": height, "captured_at": now.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")},
    }


def http_json(method: str, url: str, body: dict | None = None, headers: dict | None = None, timeout: float = 30.0) -> tuple[int, dict]:
    """One HTTP call. Returns (status, parsed JSON or {}). Network errors raise OSError."""
    data = None if body is None else json.dumps(body).encode()
    req = urllib.request.Request(url, data=data, method=method, headers={"Content-Type": "application/json", **(headers or {})})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            raw = r.read()
            return r.status, (json.loads(raw) if raw else {})
    except urllib.error.HTTPError as e:
        raw = e.read()
        try:
            return e.code, json.loads(raw) if raw else {}
        except ValueError:
            return e.code, {"error": {"message": raw[:200].decode("utf-8", "replace")}}


def wake_api(api_url: str, request=http_json, sleep=time.sleep, clock=time.monotonic, max_seconds: float = WAKE_SECONDS) -> bool:
    """Call /health until the API answers 200 (it may be asleep). Returns False if it never did."""
    deadline = clock() + max_seconds
    announced = False
    while True:
        try:
            status, _ = request("GET", f"{api_url}/health", timeout=20.0)
            if status == 200:
                return True
        except OSError:
            pass
        if clock() >= deadline:
            return False
        if not announced:
            print("Waiting for the API to wake up (Render Free can take about a minute)...", flush=True)
            announced = True
        sleep(5)


def sign_in(email: str, password: str, web_api_key: str, referer: str | None, env: dict[str, str], request=http_json) -> str:
    """Firebase email/password sign-in over REST. Returns the ID token."""
    emulator = env.get("FIREBASE_AUTH_EMULATOR_HOST")
    base = f"http://{emulator}/identitytoolkit.googleapis.com/v1" if emulator else "https://identitytoolkit.googleapis.com/v1"
    headers = {"Referer": referer} if referer else {}
    status, body = request("POST", f"{base}/accounts:signInWithPassword?key={web_api_key}",
                           {"email": email, "password": password, "returnSecureToken": True}, headers)
    if status != 200 or "idToken" not in body:
        msg = body.get("error", {}).get("message", f"HTTP {status}") if isinstance(body.get("error"), dict) else f"HTTP {status}"
        raise SystemExit(f"Sign-in failed ({msg}). Check the email, the password and --web-api-key"
                         + ("; if the key is restricted to your website, also pass --referer." if not referer else "."))
    return body["idToken"]


def save_zone(api_url: str, token: str, camera_id: str, zone_id: str, width: int, height: int, now: datetime,
              request=http_json) -> tuple[int, int]:
    """Create the zone (version 1) or save the next version. Returns (HTTP status, saved version)."""
    url = f"{api_url}/v1/cameras/{camera_id}/zones/{zone_id}"
    auth = {"Authorization": f"Bearer {token}"}
    status, current = request("GET", url, None, auth)
    if status == 404:
        version = 1
    elif status == 200:
        version = int(current["version"]) + 1
    else:
        raise SystemExit(f"Could not read the zone ({_error(current, status)}).")
    status, body = request("PUT", url, build_zone(camera_id, zone_id, version, width, height, now), auth)
    if status not in (200, 201):
        hint = " The shared login needs the 'supervisor' or 'admin' role." if status == 403 else ""
        raise SystemExit(f"Could not save the zone ({_error(body, status)}).{hint}")
    return status, version


def _error(body: dict, status: int) -> str:
    err = body.get("error") if isinstance(body, dict) else None
    return f"HTTP {status}: {err.get('message')}" if isinstance(err, dict) and err.get("message") else f"HTTP {status}"


def main(argv: list[str] | None = None, env: dict[str, str] | None = None) -> int:
    env = dict(os.environ) if env is None else env
    p = argparse.ArgumentParser(description="Save the starter zone for the staging camera.")
    p.add_argument("--api-url", required=True, help="the API address, for example https://spectrix-api.onrender.com")
    p.add_argument("--web-api-key", required=True, help="the Firebase web apiKey (public identifier)")
    p.add_argument("--email", required=True, help="the shared login email")
    p.add_argument("--referer", help="your website address, if the Firebase API key is restricted to it")
    p.add_argument("--camera", default=DEFAULT_CAMERA)
    p.add_argument("--zone", default=DEFAULT_ZONE)
    p.add_argument("--width", type=int, default=640)
    p.add_argument("--height", type=int, default=480)
    a = p.parse_args(argv)

    api_url = a.api_url.rstrip("/")
    if not (api_url.startswith("https://") or api_url.startswith("http://127.0.0.1") or api_url.startswith("http://localhost")):
        print("--api-url must be an https:// address (or http://localhost for a local rehearsal).", file=sys.stderr)
        return 2
    password = env.get("STAGING_PASSWORD") or getpass.getpass("Shared login password (input is hidden): ")

    if not wake_api(api_url):
        print(f"The API at {api_url} did not answer in {WAKE_SECONDS} s. Check the Render service and its logs.", file=sys.stderr)
        return 1
    token = sign_in(a.email, password, a.web_api_key, a.referer, env)
    status, version = save_zone(api_url, token, a.camera, a.zone, a.width, a.height, datetime.now(UTC))
    print(f"Zone {a.zone} on camera {a.camera}: {'created' if status == 201 else 'updated'} as version {version} "
          f"({a.width}x{a.height} reference frame).")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
