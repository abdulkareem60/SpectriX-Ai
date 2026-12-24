"""Browser push subscriptions (notifications on an operator's phone or laptop)."""

import re
from datetime import datetime
from typing import Annotated
from urllib.parse import urlsplit

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_validator

# The API posts to this address, so only the browsers' own push services are accepted: never an address of the
# caller's choice (it could point at an internal service).
PUSH_HOSTS = re.compile(
    r"^(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com"
    r"|([a-z0-9-]+\.)+notify\.windows\.com|([a-z0-9-]+\.)*push\.apple\.com)$"
)

# Base64url, as PushSubscription.toJSON() gives them: an uncompressed P-256 point (65 bytes) and a 16-byte secret.
P256dh = Annotated[str, StringConstraints(pattern=r"^B[A-Za-z0-9_-]{86}=?$")]
AuthSecret = Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9_-]{22}(==)?$")]


def check_endpoint(value: str) -> str:
    try:
        url = urlsplit(value)
        ok = url.scheme == "https" and url.port in (None, 443) and url.username is None and bool(PUSH_HOSTS.match(url.hostname or ""))
    except ValueError:
        ok = False
    if not ok:
        raise ValueError("endpoint must be a browser push service address")
    return value


class PushEndpoint(BaseModel):
    model_config = ConfigDict(extra="forbid")

    endpoint: Annotated[str, Field(max_length=1000)]

    _endpoint = field_validator("endpoint")(check_endpoint)


class PushKeys(BaseModel):
    model_config = ConfigDict(extra="forbid")

    p256dh: P256dh
    auth: AuthSecret


class PushSubscribe(PushEndpoint):
    keys: PushKeys


class PushReceipt(BaseModel):
    """Sent by the service worker once it has shown a notification. The token came inside that encrypted notification."""

    model_config = ConfigDict(extra="forbid")

    receipt: Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9_-]{22}$")]


class PushConfig(BaseModel):
    """`public_key` is what the browser subscribes with; null when notifications are not set up on this server."""

    public_key: str | None


class StoredSubscription(BaseModel):
    endpoint: str
    p256dh: str
    auth: str
    uid: str
    saved_at: datetime
    owner_id: str | None = None  # the browser owner it belongs to; None (older subscriptions) gets nothing
    browser_id: str | None = None  # the device; None for subscriptions saved before teams (renewed within a day of use)
