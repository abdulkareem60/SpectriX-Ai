"use client";

import Dialog from "./Dialog";
import { quietButton } from "../StatePanel";

interface Props {
  open: boolean;
  title: string;
  body: string;
  confirm: string;
  cancel: string;
  onConfirm: () => void;
  onCancel: () => void;
}

export default function ConfirmDialog({ open, title, body, confirm, cancel, onConfirm, onCancel }: Props) {
  return (
    <Dialog open={open} onClose={onCancel} label={title} className="w-[358px]">
      <div className="p-5" data-testid="confirm-dialog">
        <h2 className="text-[19px] font-semibold leading-7">{title}</h2>
        <p className="mt-2 text-[13px] leading-5 text-ui-muted">{body}</p>
        <div className="mt-6 flex gap-3">
          <button type="button" data-autofocus onClick={onCancel} className={`${quietButton} flex-1`}>
            {cancel}
          </button>
          <button type="button" onClick={onConfirm} className="h-11 flex-1 rounded-md bg-ui-danger-pill px-4 text-[13px] font-semibold text-ui-danger transition-[filter] hover:brightness-110">
            {confirm}
          </button>
        </div>
      </div>
    </Dialog>
  );
}
