"""Checks the Modal secret without printing any value: sh run.sh run check_keys.py"""
import modal
app = modal.App("spectrix-phase0-check", image=modal.Image.debian_slim(python_version="3.14").pip_install("fastapi", "livekit-api==2.0.1"))


@app.function(secrets=[modal.Secret.from_name("custom-secret")], timeout=60, region=["ap", "me"])
async def check():
    import os, re, time
    from livekit import api
    e = {k: os.environ.get(k, "") for k in ("LIVEKIT_URL", "LIVEKIT_API_KEY", "LIVEKIT_API_SECRET", "TEAM_CODE")}
    out = {"present": {k: bool(v) for k, v in e.items()}, "stray_spaces_or_quotes": [k for k, v in e.items() if v != v.strip() or v[:1] in "\"'"],
           "url_is_wss_cloud": bool(re.fullmatch(r"wss://[a-z0-9-]+\.livekit\.cloud/?", e["LIVEKIT_URL"])), "team_code_length_ok": len(e["TEAM_CODE"]) >= 12}
    try:
        lk = api.LiveKitAPI(e["LIVEKIT_URL"], e["LIVEKIT_API_KEY"], e["LIVEKIT_API_SECRET"]); t = time.time()
        r = await lk.room.list_rooms(api.ListRoomsRequest()); out |= {"livekit_accepts_keys": True, "rooms_open": len(r.rooms), "reply_ms": round((time.time() - t) * 1000)}; await lk.aclose()
    except Exception as x:  # noqa: BLE001 - name only, so no value can leak
        out |= {"livekit_accepts_keys": False, "error": type(x).__name__, "code": getattr(x, "code", None), "status": getattr(x, "status", None), "message": __import__("functools").reduce(lambda m, v: m.replace(v, "***") if v else m, e.values(), str(getattr(x, "message", "")))[:200],
                "key_shape_ok": bool(re.fullmatch(r"API[A-Za-z0-9]{8,20}", e["LIVEKIT_API_KEY"])), "secret_length": len(e["LIVEKIT_API_SECRET"]), "secret_looks_like_key": e["LIVEKIT_API_SECRET"].startswith("API")}
    if not out["livekit_accepts_keys"]:
        import urllib.request, urllib.error
        base = e["LIVEKIT_URL"].rstrip("/").replace("wss://", "https://")
        hide = lambda m: __import__("functools").reduce(lambda m, v: m.replace(v, "***"), [v for v in e.values() if v] + [base.split("//")[1].split(".")[0]], m)[:200]
        def ask(key, secret):
            tok = api.AccessToken(key, secret).with_identity("check").with_grants(api.VideoGrants(room_join=True, room="check")).to_jwt()
            try: return 200, hide(urllib.request.urlopen(urllib.request.Request(base + "/rtc/validate?access_token=" + tok), timeout=15).read().decode())
            except urllib.error.HTTPError as x: return x.code, hide(x.read().decode(errors="replace"))
        out["reason_with_your_keys"] = ask(e["LIVEKIT_API_KEY"], e["LIVEKIT_API_SECRET"])
        out["reason_with_a_made_up_key"] = ask("APIdoesnotexist1", "x" * 40)
        out["reason_with_your_key_and_a_wrong_secret"] = ask(e["LIVEKIT_API_KEY"], "x" * 40)
    return out


@app.local_entrypoint()
def main(): print("RESULT", check.remote())
