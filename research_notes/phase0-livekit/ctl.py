"""Local helper: python ctl.py start|stop|state|results|seconds  (uses the signed-in Modal client, so no team code is needed)"""
import json, sys, time, modal, session
store = modal.Dict.from_name("spectrix-phase0", create_if_missing=True); f = modal.Function.from_name("spectrix-phase0", "monitor"); c = sys.argv[1]
if c == "start": print(session.start(store, "ctl", f.spawn))
elif c == "stop": print(session.stop(store, "ctl"))
elif c == "state": print(session.current(store), "used today s:", round(session.used_today(store)))
elif c == "results":
    for k in sorted(store.keys()):
        if k.startswith(("run-", "stat-")): print(k, json.dumps(store[k])[:int(sys.argv[2]) if len(sys.argv) > 2 else 1500])
elif c == "watch":
    end, last = time.time() + float(sys.argv[2]), None
    while time.time() < end:
        s = session.current(store)
        if s["state"] != last: last = s["state"]; print(round(time.time() - end + float(sys.argv[2])), s["state"], "|", s["text"], flush=True)
        if last == "off" and len(sys.argv) > 3: break
        time.sleep(2)
