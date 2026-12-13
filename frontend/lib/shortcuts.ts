"use client";

import { useEffect, useRef, useSyncExternalStore } from "react";

// Single-key shortcuts can clash with speech input and some assistive tools, so they can be turned off (WCAG 2.1.4).
const KEY = "spectrix-shortcuts";
const listeners = new Set<() => void>();

function enabled(): boolean {
  try {
    return window.localStorage.getItem(KEY) !== "off";
  } catch {
    return true;
  }
}

export function setShortcutsEnabled(on: boolean) {
  try {
    window.localStorage.setItem(KEY, on ? "on" : "off");
  } catch {
    /* ignore */
  }
  listeners.forEach((l) => l());
}

export function useShortcutsEnabled(): boolean {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    enabled,
    () => true,
  );
}

const isTyping = (t: EventTarget | null) =>
  t instanceof HTMLElement && (t.isContentEditable || t.matches('textarea, select, input:not([type="radio"], [type="checkbox"])'));

/** A plain key press that may trigger a shortcut: no modifier, nobody typing, shortcuts turned on. */
export function isShortcut(e: KeyboardEvent | React.KeyboardEvent): boolean {
  return enabled() && !e.defaultPrevented && !e.ctrlKey && !e.metaKey && !e.altKey && !isTyping(e.target);
}

/** Page shortcuts. They do nothing while a dialog is open: dialogs handle their own keys. */
export function usePageShortcuts(handler: (e: KeyboardEvent) => void) {
  const ref = useRef(handler);
  useEffect(() => {
    ref.current = handler;
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isShortcut(e) && !document.querySelector("dialog[open]")) ref.current(e);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
}
