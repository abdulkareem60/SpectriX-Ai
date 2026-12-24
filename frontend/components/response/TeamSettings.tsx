"use client";

import { useEffect, useState } from "react";
import { UserPlus } from "lucide-react";
import { encode } from "uqr";
import { useAuth } from "../AuthProvider";
import { quietButton, solidButton } from "../StatePanel";
import { useResponseData } from "./ResponseData";
import { describeDevice, inviteDevice, removeDevice, toApiError } from "@/lib/api";
import { BrowserKeyError, joinWithInvite } from "@/lib/browserKey";
import { useNow } from "@/lib/time";
import type { TeamRole } from "@/types/team";

const ROLES: Record<TeamRole, string> = { responder: "First to respond", backup: "Backup" };
const input = "h-11 w-full min-w-0 rounded-md border border-ui-line bg-ui-panel px-3 text-base sm:text-[13px]";

function RoleField({ id, value, onChange, seconds }: { id: string; value: TeamRole; onChange: (r: TeamRole) => void; seconds: number }) {
  return (
    <>
      <select id={id} aria-label="When this device is alerted" value={value} onChange={(e) => onChange(e.target.value as TeamRole)} className={input}>
        <option value="responder">First to respond: every alert at once</option>
        <option value="backup">Backup: if nobody answers in {seconds} s</option>
      </select>
    </>
  );
}

/** Settings card: the devices that answer alerts together, this device's name, inviting one more and joining. */
export default function TeamSettings() {
  const { state: auth, getToken } = useAuth();
  const { team, reloadTeam } = useResponseData();
  const now = useNow();
  const me = team?.devices.find((d) => d.this_device);
  const [name, setName] = useState<string | null>(null);
  const [role, setRole] = useState<TeamRole | null>(null);
  const [invite, setInvite] = useState<{ code: string; expires_at: string } | null>(null);
  const [code, setCode] = useState("");
  const [removing, setRemoving] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);

  // The QR code opens /settings#join=CODE. A fragment is never sent to a server.
  useEffect(() => {
    const found = /^#join=([A-Z0-9-]{8,16})$/.exec(window.location.hash);
    if (!found) return;
    queueMicrotask(() => setCode(found[1]));
    window.history.replaceState(null, "", window.location.pathname);
    document.getElementById("team")?.scrollIntoView();
  }, []);
  const size = team?.devices.length ?? 0;
  useEffect(() => {
    if (!invite) return;
    const t = setInterval(() => void reloadTeam(), 3000); // shows the new device as soon as it joins
    return () => clearInterval(t);
  }, [invite, reloadTeam]);

  if (auth.status !== "signed-in") return null;
  const seconds = team?.escalation_seconds ?? 30;
  // A made-up name ("Device a1b2") stays out of the box: typing would only add to it.
  const label = name ?? (me && me.label !== `Device ${me.browser_id.slice(0, 4)}` ? me.label : "");
  const myRole = role ?? me?.role ?? "responder";
  const left = invite && now ? Math.max(0, Math.round((Date.parse(invite.expires_at) - now) / 1000)) : 0;

  const run = async (work: () => Promise<string>) => {
    setBusy(true);
    setNote(null);
    try {
      setNote({ ok: true, text: await work() });
    } catch (e) {
      setNote({ ok: false, text: e instanceof BrowserKeyError ? e.message : toApiError(e).message });
    } finally {
      setBusy(false);
    }
  };
  const save = () =>
    run(async () => {
      await describeDevice(await getToken(), label.trim(), myRole);
      await reloadTeam();
      return "Saved.";
    });
  const join = () =>
    run(async () => {
      await joinWithInvite(getToken, code, label.trim(), myRole);
      window.location.reload(); // every list, stream and notification on the page belongs to the earlier key
      return "Joined.";
    });

  return (
    <section id="team" className="rounded-xl border border-ui-line bg-ui-side p-5" aria-labelledby="team-title" data-testid="team-settings">
      <h2 id="team-title" className="text-[17px] font-semibold leading-[21px]">Response team</h2>
      <p className="mt-3 text-xs leading-5 text-ui-muted">
        Devices in the team see the same cameras and alerts. An alert goes to the first responders. If nobody answers in {seconds} s, it goes to everyone. The name below is shown when this device answers.
      </p>

      <form
        className="mt-4 space-y-2"
        onSubmit={(e) => {
          e.preventDefault();
          void (code ? join() : save());
        }}
      >
        <label htmlFor="device-name" className="text-xs font-semibold">This device</label>
        <input id="device-name" value={label} onChange={(e) => setName(e.target.value)} maxLength={40} placeholder="For example: Main gate guard" autoComplete="off" className={input} data-testid="device-name" />
        <RoleField id="device-role" value={myRole} onChange={setRole} seconds={seconds} />
        {size <= 1 && (
          <input
            aria-label="Code from another device"
            value={code}
            onChange={(e) => setCode(e.target.value.toUpperCase())}
            placeholder="Team code from another device (optional)"
            autoComplete="off"
            spellCheck={false}
            maxLength={16}
            className={`${input} font-mono`}
            data-testid="join-code"
          />
        )}
        {code && size <= 1 && (
          <p className="text-xs leading-5 text-ui-warn">Joining shows the team’s cameras here. Anything this browser monitored on its own then shows again only with its recovery code.</p>
        )}
        <button type="submit" disabled={busy || !label.trim() || (!!code && code.replace(/[^A-Z0-9]/g, "").length !== 8)} className={code ? solidButton : quietButton} data-testid="save-device">
          {code ? "Join team" : "Save"}
        </button>
      </form>
      {note && (
        <p className={`mt-3 text-xs ${note.ok ? "text-ui-ok" : "text-ui-danger-text"}`} role={note.ok ? "status" : "alert"}>{note.text}</p>
      )}

      <ul className="mt-5 border-t border-ui-line" data-testid="team-list">
        {team?.devices.map((d) => (
          <li key={d.browser_id} className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-ui-line py-3 text-[13px]">
            <span className="min-w-0 flex-1">
              <span className="block truncate font-medium">{d.label}{d.this_device && <span className="font-normal text-ui-muted"> · this device</span>}</span>
              <span className={`mt-0.5 block text-xs ${d.notifications ? "text-ui-muted" : "text-ui-warn"}`}>
                {ROLES[d.role]} · {d.notifications ? "notifications on" : "notifications off, sees alerts only while this site is open"}
              </span>
            </span>
            {!d.this_device &&
              (removing === d.browser_id ? (
                <button
                  type="button"
                  disabled={busy}
                  className={`${quietButton} text-ui-danger-text`}
                  onClick={() =>
                    void run(async () => {
                      await removeDevice(await getToken(), d.browser_id);
                      setRemoving(null);
                      await reloadTeam();
                      return `${d.label} was removed.`;
                    })
                  }
                >
                  Confirm remove
                </button>
              ) : (
                <button type="button" className={quietButton} onClick={() => setRemoving(d.browser_id)}>Remove</button>
              ))}
          </li>
        ))}
      </ul>

      {invite && left > 0 ? (
        <div className="mt-4 rounded-md bg-ui-panel p-4" data-testid="invite">
          <p className="text-xs leading-5">On the other phone, sign in and open this code, or type it in Settings. It works once, for {Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")}.</p>
          <JoinQr code={invite.code} />
          <p className="mt-3 select-all text-center font-mono text-[22px] font-semibold tracking-widest" data-testid="invite-code">{invite.code}</p>
          <p className="mt-2 text-xs leading-5 text-ui-warn">Whoever uses it sees your cameras and alerts. Show it only to your team.</p>
        </div>
      ) : (
        <button
          type="button"
          disabled={busy || !me}
          className={`${quietButton} mt-4`}
          data-testid="invite-device"
          onClick={() =>
            void run(async () => {
              setInvite(await inviteDevice(await getToken()));
              return "Code created.";
            })
          }
        >
          <UserPlus size={15} /> Add a device
        </button>
      )}
    </section>
  );
}

function JoinQr({ code }: { code: string }) {
  const qr = encode(`${window.location.origin}/settings#join=${code}`, { ecc: "M", border: 4 });
  const d = qr.data.flatMap((row, y) => row.map((on, x) => (on ? `M${x} ${y}h1v1h-1z` : ""))).join("");
  return (
    <svg viewBox={`0 0 ${qr.size} ${qr.size}`} className="mx-auto mt-3 size-44 rounded bg-white" role="img" aria-label="QR code to join this team" shapeRendering="crispEdges">
      <path d={d} fill="#000" />
    </svg>
  );
}
