"""The staging helper scripts: password and target safety checks, the starter zone, and the API round trip."""

import importlib.util
from datetime import UTC, datetime
from pathlib import Path

import pytest

from app.schemas.zones import ZoneV1

from .conftest import OPERATOR, SUPERVISOR

SCRIPTS = Path(__file__).resolve().parents[1] / "scripts"
NOW = datetime(2026, 11, 30, 9, 0, 0, tzinfo=UTC)


def load_script(name: str):
    spec = importlib.util.spec_from_file_location(name, SCRIPTS / f"{name}.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


user_script = load_script("create_staging_user")
zone_script = load_script("put_staging_zone")


# --- create_staging_user ------------------------------------------------------------------------------

@pytest.mark.parametrize("password", ["short", "local-dev-only-password", "a" * 30, "abcabcabcabcabcabcab"])
def test_weak_staging_passwords_are_rejected(password) -> None:
    assert user_script.password_problem(password)


def test_long_random_password_is_accepted() -> None:
    assert user_script.password_problem("kT9#mQ2vLx7!pR4wZn8@") is None


def test_script_refuses_the_emulator_and_demo_projects() -> None:
    assert user_script.target_problem("spectrix-ai-staging", {"FIREBASE_AUTH_EMULATOR_HOST": "127.0.0.1:9099"})
    assert user_script.target_problem("demo-nigahsense", {})
    assert user_script.target_problem("spectrix-ai-staging", {}) is None


def test_main_stops_before_touching_firebase_for_a_bad_target_or_password(capsys) -> None:
    assert user_script.main(["--project", "demo-nigahsense", "--email", "a@b.test"], env={}) == 2
    assert user_script.main(["--project", "real-proj", "--email", "a@b.test"], env={"STAGING_PASSWORD": "short"}) == 2
    err = capsys.readouterr().err
    assert "Refusing to run" in err and "Password rejected" in err
    assert "short" not in err.replace("Password rejected", "")  # the password is never echoed


class FakeUser:
    def __init__(self, uid: str) -> None:
        self.uid = uid


class FakeAuth:
    class UserNotFoundError(Exception):
        pass

    def __init__(self, existing: bool) -> None:
        self.existing = existing
        self.calls: list[tuple] = []

    def get_user_by_email(self, email):
        if not self.existing:
            raise self.UserNotFoundError()
        return FakeUser("uid-1")

    def create_user(self, **kw):
        self.calls.append(("create", kw))
        return FakeUser("uid-new")

    def update_user(self, uid, **kw):
        self.calls.append(("update", uid, kw))
        return FakeUser(uid)

    def set_custom_user_claims(self, uid, claims):
        self.calls.append(("claims", uid, claims))


def test_ensure_user_creates_a_new_supervisor() -> None:
    auth = FakeAuth(existing=False)
    assert user_script.ensure_user(auth, "a@b.test", "p" * 25, "supervisor") == "created"
    assert auth.calls[0][0] == "create" and auth.calls[0][1]["disabled"] is False
    assert auth.calls[-1] == ("claims", "uid-new", {"role": "supervisor"})


def test_ensure_user_resets_and_reenables_an_existing_user() -> None:
    auth = FakeAuth(existing=True)
    assert user_script.ensure_user(auth, "a@b.test", "p" * 25, "supervisor") == "updated"
    assert ("update", "uid-1", {"password": "p" * 25, "disabled": False}) in auth.calls
    assert auth.calls[-1] == ("claims", "uid-1", {"role": "supervisor"})


def test_disable_turns_the_login_off() -> None:
    auth = FakeAuth(existing=True)
    user_script.set_disabled(auth, "a@b.test", True)
    assert auth.calls == [("update", "uid-1", {"disabled": True})]


# --- put_staging_zone ---------------------------------------------------------------------------------

def test_starter_zone_is_a_valid_zone_v1() -> None:
    body = zone_script.build_zone("cam-staging", "zone-staging-right", 1, 640, 480, NOW)
    zone = ZoneV1.model_validate(body)  # polygon rules and reference frame
    assert zone.area_fraction() == pytest.approx(0.5)
    assert body["reference_frame"] == {"width": 640, "height": 480, "captured_at": "2026-11-30T09:00:00Z"}


def adapter(client, token_headers):
    """Route the script's HTTP calls into the in-memory test API."""
    def request(method, url, body=None, headers=None, timeout=30.0):
        path = "/" + url.split("/", 3)[3]
        # The test client signs as browser "a" (X-Test-Browser): zones now belong to a browser's cameras.
        h = {**token_headers, **{k: v for k, v in (headers or {}).items() if k == "Authorization"}}
        r = client.request(method, path, json=body, headers=h)
        return r.status_code, (r.json() if r.content else {})
    return request


def test_script_saves_version_1_then_version_2_through_the_real_api(client, zone_repo) -> None:
    request = adapter(client, SUPERVISOR)
    status, version = zone_script.save_zone("http://api.test", "supervisor-token", "cam-staging", "zone-staging-right", 640, 480, NOW, request)
    assert (status, version) == (201, 1)
    status, version = zone_script.save_zone("http://api.test", "supervisor-token", "cam-staging", "zone-staging-right", 640, 480, NOW, request)
    assert (status, version) == (200, 2)  # running it again is safe
    saved = client.get("/v1/cameras/cam-staging/zones/zone-staging-right", headers=OPERATOR).json()
    assert saved["version"] == 2 and saved["enabled"] is True


def test_worker_sees_the_saved_zone(client) -> None:
    from .conftest import WORKER

    zone_script.save_zone("http://api.test", "supervisor-token", "cam-staging", "zone-staging-right", 640, 480, NOW, adapter(client, SUPERVISOR))
    listed = client.get("/v1/worker/cameras/cam-staging/zones", headers=WORKER).json()
    assert [z["zone_id"] for z in listed["zones"]] == ["zone-staging-right"]


def test_operator_login_cannot_save_the_zone_and_gets_a_clear_hint(client) -> None:
    def operator_request(method, url, body=None, headers=None, timeout=30.0):
        path = "/" + url.split("/", 3)[3]
        r = client.request(method, path, json=body, headers=OPERATOR)
        return r.status_code, (r.json() if r.content else {})

    with pytest.raises(SystemExit) as e:
        zone_script.save_zone("http://api.test", "operator-token", "cam-staging", "zone-staging-right", 640, 480, NOW, operator_request)
    assert "403" in str(e.value) and "supervisor" in str(e.value)


def test_wake_api_waits_until_the_api_answers() -> None:
    answers = iter([OSError("asleep"), (503, {}), (200, {"status": "ok"})])

    def request(method, url, body=None, headers=None, timeout=30.0):
        a = next(answers)
        if isinstance(a, Exception):
            raise a
        return a

    ticks = iter(range(0, 1000, 5))
    assert zone_script.wake_api("https://api.test", request=request, sleep=lambda s: None, clock=lambda: next(ticks)) is True


def test_wake_api_gives_up_after_the_deadline() -> None:
    ticks = iter(range(0, 1000, 60))

    def request(method, url, body=None, headers=None, timeout=30.0):
        raise OSError("down")

    assert zone_script.wake_api("https://api.test", request=request, sleep=lambda s: None, clock=lambda: next(ticks), max_seconds=100) is False


def test_sign_in_sends_the_referer_and_explains_a_rejected_key() -> None:
    seen = {}

    def request(method, url, body=None, headers=None, timeout=30.0):
        seen["headers"] = headers
        return 400, {"error": {"message": "API_KEY_HTTP_REFERRER_BLOCKED"}}

    with pytest.raises(SystemExit) as e:
        zone_script.sign_in("a@b.test", "pw", "key", None, {}, request=request)
    assert "--referer" in str(e.value)

    def ok(method, url, body=None, headers=None, timeout=30.0):
        seen["headers"] = headers
        return 200, {"idToken": "tok"}

    assert zone_script.sign_in("a@b.test", "pw", "key", "https://site.test/", {}, request=ok) == "tok"
    assert seen["headers"] == {"Referer": "https://site.test/"}


def test_script_rejects_a_plain_http_remote_api(capsys) -> None:
    rc = zone_script.main(["--api-url", "http://example.com", "--web-api-key", "k", "--email", "a@b.test"], env={"STAGING_PASSWORD": "x"})
    assert rc == 2 and "https://" in capsys.readouterr().err
