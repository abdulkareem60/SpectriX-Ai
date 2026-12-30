import { jsPDF } from "jspdf";
import { autoTable } from "jspdf-autotable";
import { SITE_NAME, cameraName, zoneName } from "../cameras";
import { shortId } from "../incidents";
import { countBy, dateTimePKT } from "../insights";
import { type Report, statusLabel } from ".";
import type { Incident } from "@/types/incident";

// A4 in millimetres.
const W = 210;
const H = 297;
const M = 15;
const FOOT = 16;
const INK = "#111827";
const MUTED = "#5b6472";
const LINE = "#d5dae1";
const PT = 0.3528; // millimetres
const LEADING = 1.35;

/**
 * The PDF's built-in fonts only have Western European letters. Anything else (Urdu notes, for example) is drawn by the
 * browser, which has the fonts and joins the letters correctly, and placed as a picture.
 */
const plain = (s: string) => /^[\x20-\x7e\xa0-\xff\u2013\u2014\u2018\u2019\u201c\u201d\u2026\u2022]*$/.test(s);

/** Writes wrapped text with its top at `y` and returns its height. Pass `draw: false` to only measure it. */
function text(doc: jsPDF, value: string, x: number, y: number, width: number, { size = 9, color = INK, bold = false, draw = true } = {}): number {
  const paragraphs = value.replace(/\t/g, " ").split(/\r\n|\r|\n/);
  const line = size * PT * LEADING;
  if (paragraphs.every(plain)) {
    doc.setFont("helvetica", bold ? "bold" : "normal").setFontSize(size).setTextColor(color);
    const lines = paragraphs.flatMap((p) => doc.splitTextToSize(p, width) as string[]);
    if (draw) lines.forEach((l, i) => doc.text(l, x, y + i * line + size * PT));
    return lines.length * line;
  }
  const px = 8; // canvas pixels per millimetre (about 200 dpi)
  const canvas = document.createElement("canvas");
  const g = canvas.getContext("2d")!;
  const font = `${bold ? "bold " : ""}${size * PT * px}px "Segoe UI", "Noto Sans", "Noto Naskh Arabic", "Geeza Pro", Tahoma, sans-serif`;
  g.font = font;
  const lines: string[] = [];
  for (const p of paragraphs) {
    let current = "";
    for (const word of p.split(" ")) {
      const next = current ? `${current} ${word}` : word;
      if (current && g.measureText(next).width > width * px) {
        lines.push(current);
        current = word;
      } else current = next;
      while (g.measureText(current).width > width * px && [...current].length > 1) {
        const letters = [...current]; // one long word: break it
        let n = letters.length;
        while (n > 1 && g.measureText(letters.slice(0, n).join("")).width > width * px) n--;
        lines.push(letters.slice(0, n).join(""));
        current = letters.slice(n).join("");
      }
    }
    lines.push(current);
  }
  const tall = line * 1.25; // Urdu letters reach further above and below the line
  if (draw) {
    canvas.width = Math.ceil(width * px);
    canvas.height = Math.ceil(lines.length * tall * px);
    g.font = font;
    g.fillStyle = color;
    g.textBaseline = "middle";
    lines.forEach((l, i) => {
      const rtl = /^[^\p{L}]*[\p{Script=Arabic}\p{Script=Hebrew}]/u.test(l);
      g.direction = rtl ? "rtl" : "ltr";
      g.textAlign = rtl ? "right" : "left";
      g.fillText(l, rtl ? canvas.width : 0, (i + 0.5) * tall * px);
    });
    doc.addImage(canvas.toDataURL("image/png"), "PNG", x, y, width, lines.length * tall, undefined, "FAST");
  }
  return lines.length * tall;
}

export async function pdfReport({ items, choices, facts, notices, pictures }: Report): Promise<Blob> {
  const doc = new jsPDF({ unit: "mm", format: "a4", compress: true });
  doc.setProperties({ title: "Restricted-zone incident report", creator: "SpectriX Ai" });
  const width = W - 2 * M;
  let y = M;
  y += text(doc, "Restricted-zone incident report", M, y, width, { size: 18, bold: true }) + 1;
  y += text(doc, "Detections are possible incidents until an operator reviews them.", M, y, width, { color: MUTED }) + 4;
  for (const [label, value] of facts) {
    text(doc, label, M, y, 28, { color: MUTED });
    y += text(doc, value, M + 28, y, width - 28) + 1;
  }
  for (const n of notices) y += text(doc, n, M, y + 2, width, { bold: true, color: "#9a3412" }) + 2;
  y += 4;

  if (!items.length) {
    text(doc, "No incidents match these choices.", M, y, width, { size: 11, bold: true });
  } else {
    const counts = (label: string, rows: { label: string; count: number }[]) => {
      y += text(doc, `${label}: ${rows.map((r) => `${r.label} ${r.count}`).join(" · ")}`, M, y, width) + 1;
    };
    counts("By camera", countBy(items, (i) => i.camera_id, cameraName));
    counts("By zone", countBy(items, (i) => i.zone_id ?? "", zoneName));
    autoTable(doc, {
      startY: y + 3,
      margin: { left: M, right: M, top: M, bottom: FOOT + 2 },
      head: [["Incident", "Date and time", "Entries", "Camera", "Zone", "Status", "Acknowledged"]],
      body: items.map((i) => [shortId(i.id), dateTimePKT(i.occurred_at), String(i.event_count), cameraName(i.camera_id), zoneName(i.zone_id), statusLabel(i.status), i.acknowledged_at ? dateTimePKT(i.acknowledged_at) : "–"]),
      theme: "plain",
      styles: { font: "helvetica", fontSize: 8.5, textColor: INK, cellPadding: { vertical: 1.8, horizontal: 1.5 }, lineColor: LINE, lineWidth: { bottom: 0.2 }, overflow: "linebreak" },
      headStyles: { fontStyle: "bold", textColor: MUTED },
      columnStyles: { 0: { cellWidth: 25 }, 1: { cellWidth: 33 }, 2: { cellWidth: 14 }, 5: { cellWidth: 25 }, 6: { cellWidth: 33 } },
      rowPageBreak: "avoid",
      willDrawCell: (d) => {
        if (!plain(d.cell.text.join(""))) d.cell.text = [];
      },
      didDrawCell: (d) => {
        const raw = String(d.cell.raw ?? "");
        if (!plain(raw)) text(doc, raw, d.cell.x + 1.5, d.cell.y + 1, d.cell.width - 3, { size: 8.5 });
      },
    });
    details(doc, items, choices.notes, choices.snapshots, pictures);
  }

  const pages = doc.getNumberOfPages();
  for (let p = 1; p <= pages; p++) {
    doc.setPage(p);
    doc.setDrawColor(LINE).setLineWidth(0.2).line(M, H - FOOT, W - M, H - FOOT);
    text(doc, `SpectriX Ai · ${SITE_NAME}`, M, H - FOOT + 2.5, width - 40, { size: 8, color: MUTED });
    doc.setFont("helvetica", "normal").setFontSize(8).setTextColor(MUTED).text(`Page ${p} of ${pages}`, W - M, H - FOOT + 2.5 + 8 * PT, { align: "right" });
  }
  return doc.output("blob");
}

const WHY = { none: "No snapshot was captured.", missing: "The snapshot was never uploaded.", failed: "The snapshot couldn’t be downloaded." };

/** One block per incident that has a snapshot or a note to show. */
function details(doc: jsPDF, items: Incident[], notes: boolean, snapshots: boolean, pictures: Report["pictures"]) {
  const shown = items.filter((i) => (snapshots && pictures.has(i.id)) || (notes && i.acknowledgement_note));
  if (!shown.length) return;
  doc.addPage();
  let y = M + text(doc, snapshots ? "Snapshots and notes" : "Acknowledgement notes", M, M, W - 2 * M, { size: 13, bold: true }) + 3;
  const PIC_W = 72;
  const PIC_H = 45;
  for (const i of shown) {
    const picture = snapshots ? pictures.get(i.id) : undefined;
    const x = picture ? M + PIC_W + 5 : M;
    const w = W - M - x;
    const note = notes ? i.acknowledgement_note : null;
    const lines: [string, object][] = [
      [`${shortId(i.id)} · ${statusLabel(i.status)}`, { bold: true, size: 10 }],
      [`${dateTimePKT(i.occurred_at)} (UTC+05:00)`, {}],
      [`${cameraName(i.camera_id)} · ${zoneName(i.zone_id)}`, {}],
      ...(i.event_count > 1 ? ([[`${i.event_count} entries, last ${dateTimePKT(i.last_event_at)}`, {}]] as [string, object][]) : []),
      ...(i.acknowledged_at ? ([[`Acknowledged ${dateTimePKT(i.acknowledged_at)}`, { color: MUTED }]] as [string, object][]) : []),
      ...(note ? ([["Note", { color: MUTED }], [note, {}]] as [string, object][]) : []),
    ];
    const height = Math.max(picture ? PIC_H : 0, lines.reduce((a, [t, o]) => a + text(doc, t, 0, 0, w, { ...o, draw: false }) + 1, 0));
    if (y + height > H - FOOT - 3) {
      doc.addPage();
      y = M;
    }
    if (picture) {
      doc.setFillColor("#eef1f5").rect(M, y, PIC_W, PIC_H, "F");
      let failed: keyof typeof WHY | null = typeof picture === "string" ? picture : null;
      if (typeof picture !== "string") {
        try {
          const p = doc.getImageProperties(picture);
          const scale = Math.min(PIC_W / p.width, PIC_H / p.height);
          doc.addImage(picture, "JPEG", M + (PIC_W - p.width * scale) / 2, y + (PIC_H - p.height * scale) / 2, p.width * scale, p.height * scale);
        } catch {
          failed = "failed"; // a damaged picture must not stop the whole report
        }
      }
      if (failed) text(doc, WHY[failed], M + 4, y + PIC_H / 2 - 2, PIC_W - 8, { size: 8, color: MUTED });
    }
    let at = y;
    for (const [t, o] of lines) at += text(doc, t, x, at, w, o) + 1;
    y += height + 6;
  }
}
