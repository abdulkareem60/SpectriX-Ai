"""Checks the join passes on the real LiveKit Cloud room, without printing any key: sh run.sh run authcheck.py
1) the monitor's alert reaches a viewer  2) a viewer's forged alert is refused  3) two devices with one name stay connected together"""
import modal
from pathlib import Path
app = modal.App("spectrix-phase0-check", image=modal.Image.debian_slim(python_version="3.14").pip_install("livekit==1.3.0", "livekit-api==2.0.1")
                .env({"PYTHONPATH": "/p0"}).add_local_file(Path(__file__).parent / "session.py", "/p0/session.py"))


@app.function(secrets=[modal.Secret.from_name("custom-secret")], timeout=120, region=["ap", "me"])
async def check():
    import asyncio, os, uuid
    from livekit import rtc
    from session import make_token
    url, room_name, out = os.environ["LIVEKIT_URL"], "authcheck-" + uuid.uuid4().hex[:6], {}
    got = {"viewer": [], "monitor": [], "phone": []}

    async def join(ident, publish, data, box):
        r = rtc.Room()
        r.on("data_received", lambda p, box=box: got[box].append((p.topic, p.participant.identity if p.participant else None)))
        await r.connect(url, make_token(ident, room_name, publish, data)); return r

    mon = await join("monitor", False, True, "monitor")
    lap = await join("kareem-aaaaaa", True, False, "viewer")
    phone = await join("kareem-bbbbbb", True, False, "phone")
    await asyncio.sleep(2)
    await mon.local_participant.publish_data(b'{"real":1}', reliable=True, topic="alert")
    try:
        await lap.local_participant.publish_data(b'{"forged":1}', reliable=True, topic="alert"); out["forged_send_call"] = "accepted by the SDK"
    except Exception as e:  # noqa: BLE001
        out["forged_send_call"] = "refused: " + type(e).__name__
    await asyncio.sleep(4)
    out["genuine_alert_reached_viewer"] = ("alert", "monitor") in got["viewer"]
    out["genuine_alert_reached_second_device"] = ("alert", "monitor") in got["phone"]
    out["forged_alert_reached_anyone"] = any(w == "kareem-aaaaaa" for b in got.values() for _t, w in b)
    out["both_devices_connected"] = [lap.connection_state == rtc.ConnectionState.CONN_CONNECTED, phone.connection_state == rtc.ConnectionState.CONN_CONNECTED]
    out["monitor_sees"] = sorted(p.identity for p in mon.remote_participants.values())
    for r in (mon, lap, phone): await r.disconnect()
    return out


@app.local_entrypoint()
def main(): print("RESULT", check.remote())
