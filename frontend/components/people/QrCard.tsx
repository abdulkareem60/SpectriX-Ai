"use client";

import { useMemo } from "react";
import { Printer } from "lucide-react";
import { encode } from "uqr";
import Dialog, { CloseButton } from "../console/Dialog";
import { solidButton } from "../StatePanel";
import type { Card } from "@/types/people";

/** The new card, once. The code is drawn here in the browser and is not stored anywhere in readable form. */
export default function QrCard({ card, name, onClose }: { card: Card | null; name: string; onClose: () => void }) {
  return (
    <Dialog open={!!card} onClose={onClose} label="New QR card" className="w-[440px]">
      {card && <CardBody card={card} name={name} onClose={onClose} />}
    </Dialog>
  );
}

function CardBody({ card, name, onClose }: { card: Card; name: string; onClose: () => void }) {
  const path = useMemo(() => {
    const qr = encode(card.code, { ecc: "M", border: 4 });
    const d = qr.data.flatMap((row, y) => row.map((on, x) => (on ? `M${x} ${y}h1v1h-1z` : ""))).join("");
    return { d, size: qr.size };
  }, [card.code]);
  return (
    <div className="relative p-5">
      <CloseButton onClick={onClose} />
      <h2 className="pr-14 text-[21px] font-semibold leading-[30px]">Card for {name}</h2>
      <p className="mt-2 text-[13px] leading-5 text-ui-muted">Print it now. This code is shown only once, and any earlier card for this person has stopped working.</p>
      <div className="print-card mt-4 rounded-lg bg-white p-3 text-center text-black">
        <svg viewBox={`0 0 ${path.size} ${path.size}`} shapeRendering="crispEdges" role="img" aria-label="QR code of the card" data-testid="card-qr" className="mx-auto w-full max-w-[320px]">
          <rect width={path.size} height={path.size} fill="#fff" />
          <path d={path.d} fill="#000" />
        </svg>
        <p className="mt-1 text-xs font-semibold">SpectriX Ai check-in card · {card.person_id.slice(-4).toUpperCase()}</p>
      </div>
      <p className="mt-3 text-xs leading-[18px] text-ui-muted">The code prints 12 cm wide so the camera can read it from about a metre away. The name is left off in case the card is lost.</p>
      <button type="button" onClick={() => window.print()} className={`${solidButton} mt-4 w-full`} data-autofocus>
        <Printer size={16} /> Print card
      </button>
    </div>
  );
}
