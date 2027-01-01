"""Browser keys (see app/browsers.py) and live-monitoring requests."""

import re
from datetime import datetime
from typing import Annotated, Any

from pydantic import BaseModel, ConfigDict, Field, StringConstraints

Label = Annotated[str, Field(max_length=80)]


class BrowserRegister(BaseModel):
    model_config = ConfigDict(extra="forbid")

    public_key: dict[str, Any]  # a P-256 public JWK: kty, crv, x, y
    label: Label = ""


class BrowserRecover(BrowserRegister):
    recovery_code: Annotated[str, StringConstraints(min_length=20, max_length=40, pattern=re.compile(r"^[A-Za-z0-9 -]+$"))]


class BrowserLink(BrowserRegister):
    link_code: Annotated[str, StringConstraints(min_length=10, max_length=20, pattern=re.compile(r"^[A-Za-z0-9 -]+$"))]


class BrowserLinkCode(BaseModel):
    link_code: str
    expires_at: datetime


class BrowserRegistered(BaseModel):
    browser_id: str
    created_at: datetime
    recovery_code: str | None = None  # only in the first answer for a new browser, and after a recovery


class BrowserInfo(BaseModel):
    browser_id: str
    created_at: datetime
    label: str


class CameraStop(BaseModel):
    model_config = ConfigDict(extra="forbid")

    camera: Annotated[str, StringConstraints(pattern=r"^([a-z0-9][a-z0-9_-]{0,63})?$")] = ""  # empty: every camera


class LiveJoin(BaseModel):
    model_config = ConfigDict(extra="forbid")

    camera: Annotated[str, StringConstraints(pattern=r"^([a-z0-9][a-z0-9_-]{0,63})?$")] = ""
    device: Annotated[str, StringConstraints(pattern=r"^[a-f0-9]{0,6}$")] = ""
