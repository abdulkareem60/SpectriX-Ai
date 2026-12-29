"use client";

import Dialog, { CloseButton } from "./Dialog";
import { setShortcutsEnabled, useShortcutsEnabled } from "@/lib/shortcuts";

const KEYS: [string, string][] = [
  ["/", "Search incidents"],
  ["F", "Filters"],
  ["Enter", "Review newest"],
  ["1–8", "Review that row"],
  ["↓ ↑", "Move between rows"],
  ["R", "Review focused row"],
  ["C", "Clear all filters"],
  ["?", "Help and shortcuts"],
  ["Esc", "Close any dialog"],
];
const ZONE_KEYS: [string, string][] = [
  ["Tab", "Select a point"],
  ["← ↑ ↓ →", "Move it 1 px; with Shift, 10 px"],
  ["Delete", "Remove the point"],
  ["Ctrl Z", "Undo"],
];

/** What the label on a camera picture means. */
const CAMERA_STATES: [string, string, string][] = [
  ["Live", "text-ui-ok", "Real-time video"],
  ["Preview", "text-ui-accent", "A new picture every second"],
  ["Stale", "text-ui-warn", "The picture stopped updating"],
  ["Offline", "text-ui-danger", "No connection to the camera"],
  ["Recorded", "text-ui-muted", "Saved footage, never monitored"],
];

export default function HelpDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const enabled = useShortcutsEnabled();
  return (
    <Dialog open={open} onClose={onClose} label="Help and shortcuts" className="w-[358px]">
      <div className="relative p-5">
        <CloseButton onClick={onClose} />
        <h2 className="pr-14 text-[21px] font-semibold leading-[30px]">Help &amp; shortcuts</h2>
        <Keys title="On the Incidents page" keys={KEYS} />
        <Keys title="In the zone editor" keys={ZONE_KEYS} />
        <h3 className="mt-4 text-xs font-semibold text-ui-muted">Camera labels</h3>
        <dl className="mt-2 grid grid-cols-[84px_1fr] gap-y-2 text-xs">
          {CAMERA_STATES.map(([label, tone, what]) => (
            <div key={label} className="contents">
              <dt className={`text-[11px] font-semibold uppercase ${tone}`}>{label}</dt>
              <dd>{what}</dd>
            </div>
          ))}
        </dl>
        <button
          type="button"
          role="switch"
          aria-checked={enabled}
          onClick={() => setShortcutsEnabled(!enabled)}
          className="mt-5 flex h-11 w-full items-center justify-between rounded-md bg-ui-control px-3 text-xs font-medium transition-colors hover:bg-ui-control-hover"
        >
          Single-key shortcuts
          <span className={enabled ? "text-ui-ok" : "text-ui-muted"}>{enabled ? "On" : "Off"}</span>
        </button>
        <p className="mt-3 text-xs leading-[19px] text-ui-muted">
          Motion follows your device settings. A detection is a possible incident until someone reviews it.
        </p>
      </div>
    </Dialog>
  );
}

function Keys({ title, keys }: { title: string; keys: [string, string][] }) {
  return (
    <>
      <h3 className="mt-4 text-xs font-semibold text-ui-muted">{title}</h3>
      <dl className="mt-2 grid grid-cols-[84px_1fr] gap-y-2 text-xs">
        {keys.map(([key, what]) => (
          <div key={key} className="contents">
            <dt>
              <kbd className="whitespace-nowrap rounded bg-ui-control px-1.5 py-0.5 font-sans font-medium">{key}</kbd>
            </dt>
            <dd>{what}</dd>
          </div>
        ))}
      </dl>
    </>
  );
}
