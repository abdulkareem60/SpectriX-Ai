"""Browser keys (see app/browsers.py) and live-monitoring requests."""

import re
from datetime import datetime
from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints

Label = Annotated[str, Field(max_length=80)]
# responder: told about every alert at once. backup: told only when nobody answered in time (and about every SOS).
Role = Literal["responder", "backup"]


class BrowserRegister(BaseModel):
    model_config = ConfigDict(extra="forbid")

    public_key: dict[str, Any]  # a P-256 public JWK: kty, crv, x, y
    label: Label = ""


class BrowserRecover(BrowserRegister):
    recovery_code: Annotated[str, StringConstraints(min_length=20, max_length=40, pattern=re.compile(r"^[A-Za-z0-9 -]+$"))]


class BrowserRegistered(BaseModel):
    browser_id: str
    created_at: datetime
    recovery_code: str | None = None  # only in the first answer for a new browser, and after a recovery


class BrowserInfo(BaseModel):
    browser_id: str
    created_at: datetime
    label: str
    role: Role = "responder"


class BrowserUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    label: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=40)]
    role: Role


class BrowserJoin(BrowserUpdate):
    public_key: dict[str, Any]
    invite_code: Annotated[str, StringConstraints(min_length=8, max_length=16, pattern=re.compile(r"^[A-Za-z0-9 -]+$"))]


class Invite(BaseModel):
    code: str
    expires_at: datetime


class TeamDevice(BrowserInfo):
    this_device: bool
    notifications: bool  # a push subscription is stored for it


class Team(BaseModel):
    devices: list[TeamDevice]
    escalation_seconds: int


class LiveJoin(BaseModel):
    model_config = ConfigDict(extra="forbid")

    camera: Annotated[str, StringConstraints(pattern=r"^([a-z0-9][a-z0-9_-]{0,63})?$")] = ""
    device: Annotated[str, StringConstraints(pattern=r"^[a-f0-9]{0,6}$")] = ""
