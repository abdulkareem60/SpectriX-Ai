"""Client for the internal GPU runner on Modal (live/app.py): start, stop, state, and LiveKit passes.

Only the API calls it, with a shared secret, after it has checked which browser owns the session. The runner holds
the LiveKit and GPU credentials; browsers never call it (except its public clock, /api/time).
"""

import json
import urllib.error
import urllib.request
from typing import Any, Protocol

from ..errors import ApiError

TIMEOUT_SECONDS = 60  # the runner's small web container can take several seconds to start


class LiveRunner(Protocol):
    def call(self, path: str, body: dict[str, Any] | None = None) -> dict[str, Any]: ...


class HttpLiveRunner:
    def __init__(self, url: str, key: str) -> None:
        self._url, self._key = url.rstrip("/"), key

    def call(self, path: str, body: dict[str, Any] | None = None) -> dict[str, Any]:
        req = urllib.request.Request(
            self._url + path,
            data=json.dumps(body or {}).encode(),
            headers={"Content-Type": "application/json", "X-Runner-Key": self._key, "User-Agent": "spectrix-api"},
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=TIMEOUT_SECONDS) as res:
                return json.loads(res.read() or b"{}")
        except urllib.error.HTTPError as e:
            detail = ""
            try:
                detail = str(json.loads(e.read() or b"{}").get("detail") or "")
            except ValueError:
                pass
            if e.code in (400, 409):
                raise ApiError(e.code, "live_refused", detail or "Live monitoring refused this request.") from None
            raise ApiError(502, "live_unavailable", "Live monitoring isn't available right now. Try again in a moment.") from None
        except (urllib.error.URLError, TimeoutError, ValueError):
            raise ApiError(502, "live_unavailable", "Live monitoring isn't available right now. Try again in a moment.") from None
