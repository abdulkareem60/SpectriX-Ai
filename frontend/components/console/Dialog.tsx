"use client";

import { useEffect, useRef } from "react";
import { X } from "lucide-react";

interface DialogProps {
  open: boolean;
  onClose: () => void;
  label: string;
  /** Size and surface of the dialog. */
  className?: string;
  onKeyDown?: (e: React.KeyboardEvent<HTMLDialogElement>) => void;
  children: React.ReactNode;
}

/**
 * Modal built on the native <dialog>: the browser traps focus, closes on Esc and returns focus to the control that
 * opened it. A click on the backdrop also closes it.
 */
export default function Dialog({ open, onClose, label, className = "", onKeyDown, children }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      d.showModal();
      // Otherwise the browser focuses the first control, which is usually Close.
      d.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    }
    if (!open && d.open) d.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      aria-label={label}
      onClose={onClose}
      onClick={(e) => e.target === ref.current && onClose()}
      onKeyDown={onKeyDown}
      className={`m-auto max-h-[calc(100dvh-32px)] max-w-[calc(100vw-32px)] overflow-y-auto overscroll-contain rounded-xl bg-ui-panel p-0 text-ui-text ${className}`}
    >
      {open && children}
    </dialog>
  );
}

export function CloseButton({ onClick, className = "absolute right-3.5 top-2.5" }: { onClick: () => void; className?: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label="Close"
      className={`${className} flex size-11 items-center justify-center rounded-md bg-ui-control text-ui-muted transition-colors hover:bg-ui-control-hover hover:text-ui-text`}
    >
      <X size={20} strokeWidth={1.7} />
    </button>
  );
}
