"use client";

import { useCallback, useEffect, useState } from "react";
import { Loader, QrCode, UserPlus } from "lucide-react";
import { useAuth } from "../AuthProvider";
import ConfirmDialog from "../console/ConfirmDialog";
import { useConsoleData } from "../console/ConsoleData";
import { card, cardTitle } from "../insights/InsightsControls";
import StatePanel, { quietButton, solidButton } from "../StatePanel";
import PermissionDialog from "./PermissionDialog";
import PilotSetup from "./PilotSetup";
import QrCard from "./QrCard";
import RegisterDialog from "./RegisterDialog";
import { cancelCard, getPilot, issueCard, listPeople, revokePermission, toApiError, withdrawPerson } from "@/lib/api";
import { cameraName, zoneName } from "@/lib/cameras";
import { peopleError, type PermissionState, permissionState } from "@/lib/people";
import { clockPKT, dayPKT, useNow } from "@/lib/time";
import type { Card, Permission, Person } from "@/types/people";

const stateLabel: Record<PermissionState, string> = { active: "Active now", upcoming: "Not started", expired: "Expired", revoked: "Revoked" };
const at = (iso: string) => `${dayPKT(iso)}, ${clockPKT(iso)}`;

interface Ask {
  title: string;
  body: string;
  confirm: string;
  go: (token: string) => Promise<unknown>;
}

export default function PeopleManager() {
  const { getToken } = useAuth();
  const { pilot, setPilot } = useConsoleData();
  const now = useNow();
  const [people, setPeople] = useState<Person[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [setup, setSetup] = useState(false);
  const [registering, setRegistering] = useState(false);
  const [permitting, setPermitting] = useState<Person | null>(null);
  const [newCard, setNewCard] = useState<{ card: Card; name: string } | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const token = await getToken();
      const [p, list] = await Promise.all([getPilot(token), listPeople(token)]);
      setPilot(p);
      setPeople(list);
      setFailed(null);
    } catch (e) {
      const err = toApiError(e);
      setFailed(err.status === 404 ? "This site’s server doesn’t have Registered people yet. Ask your administrator to update it." : err.message);
    }
  }, [getToken, setPilot]);
  useEffect(() => {
    queueMicrotask(() => void load());
  }, [load]);

  /** Runs a change, then reads the list again so the page always shows what the server saved. */
  const run = async (go: (token: string) => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await go(await getToken());
    } catch (e) {
      setError(`That change wasn’t saved. ${peopleError(e)}`);
    }
    await load();
    setBusy(false);
  };

  if (failed)
    return (
      <section className={`${card} mt-6 p-6`}>
        <StatePanel icon={null} title="Registered people isn’t available" body={failed} action={<button type="button" onClick={() => void load()} className={solidButton}>Try again</button>} />
      </section>
    );
  if (!people) return <p className="mt-6 flex items-center gap-2.5 text-[13px] text-ui-muted" role="status"><Loader size={18} className="animate-spin" /> Loading…</p>;

  const showSetup = setup || !pilot;
  const active = people.filter((p) => p.status === "active");
  const withdrawn = people.length - active.length;

  return (
    <>
      <p className="mt-5 max-w-3xl rounded-md bg-ui-control px-3.5 py-2.5 text-xs leading-[18px] text-ui-muted">
        Pilot. A printed card can be lent or copied, so a match is a hint for the operator, not proof. Every entry still raises an alert, whoever it is. This list belongs to this browser only.
      </p>
      {showSetup ? (
        <PilotSetup
          pilot={pilot}
          onClose={pilot ? () => setSetup(false) : undefined}
          onSaved={(p) => {
            setPilot(p);
            setSetup(false);
          }}
        />
      ) : (
        <section className={`${card} mt-6 flex flex-wrap items-center justify-between gap-4 p-4 sm:p-5`} data-testid="pilot-summary">
          <div>
            <h2 className={cardTitle}>Check-in point</h2>
            <p className="mt-1.5 text-[13px] text-ui-muted">
              {cameraName(pilot.camera_id)} · {zoneName(pilot.zone_id)} · <span className={pilot.enabled ? "text-ui-ok" : "text-ui-warn"}>{pilot.enabled ? "On" : "Off"}</span>
            </p>
          </div>
          <button type="button" onClick={() => setSetup(true)} className={quietButton}>Change</button>
        </section>
      )}

      <section className={`${card} mt-5 p-4 sm:p-5`} aria-labelledby="people-list">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id="people-list" className={cardTitle}>People</h2>
          <button type="button" onClick={() => setRegistering(true)} className={solidButton} data-testid="register-person"><UserPlus size={16} /> Register a person</button>
        </div>
        {error && <p role="alert" className="mt-3 rounded-md bg-ui-danger-bg px-3.5 py-2.5 text-xs text-ui-danger-text">{error}</p>}
        {!active.length && <p className="mt-5 text-[13px] text-ui-muted">Nobody is registered in this browser yet.</p>}
        <ul className="mt-4 divide-y divide-ui-line">
          {active.map((p) => (
            <li key={p.person_id} className="py-5 first:pt-1 last:pb-1" data-testid="person">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <h3 className="break-words text-[15px] font-semibold">{p.display_name}</h3>
                  <p className="mt-1 text-xs leading-[18px] text-ui-muted">
                    Consent given {at(p.consent_given_at)}
                    <br />
                    {p.card_issued_at ? `Card issued ${at(p.card_issued_at)}` : "No working card"}
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    className={quietButton}
                    onClick={() => {
                      const make = async (token: string) => setNewCard({ card: await issueCard(token, p.person_id), name: p.display_name ?? "" });
                      if (p.card_issued_at) setAsk({ title: "Replace the card?", body: "The current card stops working at once.", confirm: "Replace card", go: make });
                      else void run(make);
                    }}
                  >
                    <QrCode size={15} /> {p.card_issued_at ? "Replace card" : "Create card"}
                  </button>
                  {p.card_issued_at && (
                    <button type="button" disabled={busy} className={quietButton} onClick={() => setAsk({ title: "Cancel this card?", body: "Use this when a card is lost. Entries with it will show Not confirmed.", confirm: "Cancel card", go: (t) => cancelCard(t, p.person_id) })}>
                      Cancel card
                    </button>
                  )}
                  <button type="button" disabled={busy || !pilot} className={quietButton} onClick={() => setPermitting(p)}>Give permission</button>
                  <button
                    type="button"
                    disabled={busy}
                    className={`${quietButton} text-ui-danger-text!`}
                    onClick={() => setAsk({ title: `Withdraw consent for ${p.display_name}?`, body: "Their name, card and permissions are erased. This can’t be undone. Past alerts and snapshots stay.", confirm: "Withdraw", go: (t) => withdrawPerson(t, p.person_id) })}
                  >
                    Withdraw consent
                  </button>
                </div>
              </div>
              <Permissions items={p.permissions} now={now ?? 0} busy={busy} onRevoke={(id) => setAsk({ title: "Revoke this permission?", body: "Entries from now on will show No valid permission.", confirm: "Revoke", go: (t) => revokePermission(t, p.person_id, id) })} />
            </li>
          ))}
        </ul>
        {withdrawn > 0 && <p className="mt-4 text-xs text-ui-muted">{withdrawn} {withdrawn === 1 ? "person has" : "people have"} withdrawn. Their details were erased.</p>}
      </section>

      <RegisterDialog
        open={registering}
        onClose={() => setRegistering(false)}
        onRegistered={() => {
          setRegistering(false);
          void load();
        }}
      />
      {pilot && (
        <PermissionDialog
          person={permitting}
          pilot={pilot}
          now={now ?? 0}
          onClose={() => setPermitting(null)}
          onGiven={() => {
            setPermitting(null);
            void load();
          }}
        />
      )}
      <QrCard card={newCard?.card ?? null} name={newCard?.name ?? ""} onClose={() => setNewCard(null)} />
      <ConfirmDialog
        open={!!ask}
        title={ask?.title ?? ""}
        body={ask?.body ?? ""}
        confirm={ask?.confirm ?? ""}
        cancel="Keep"
        onCancel={() => setAsk(null)}
        onConfirm={() => {
          const go = ask?.go;
          setAsk(null);
          if (go) void run(go);
        }}
      />
    </>
  );
}

function Permissions({ items, now, busy, onRevoke }: { items: Permission[]; now: number; busy: boolean; onRevoke: (id: string) => void }) {
  if (!items.length) return <p className="mt-3 text-xs text-ui-muted">No permission. Their entries will show No valid permission.</p>;
  return (
    <ul className="mt-3 space-y-2">
      {items.map((p) => {
        const state = permissionState(p, now);
        return (
          <li key={p.permission_id} className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-md bg-ui-control px-3.5 py-2 text-xs" data-testid="permission">
            <span className={`font-semibold ${state === "active" ? "text-ui-ok" : "text-ui-muted"}`}>{stateLabel[state]}</span>
            <span>{zoneName(p.zone_id)}</span>
            <span className="tabular-nums text-ui-muted">{at(p.valid_from)} to {at(p.valid_to)}</span>
            {(state === "active" || state === "upcoming") && (
              <button type="button" disabled={busy} onClick={() => onRevoke(p.permission_id)} className="ml-auto h-9 rounded-md px-2 font-medium text-ui-accent underline-offset-4 hover:underline">Revoke</button>
            )}
          </li>
        );
      })}
    </ul>
  );
}
