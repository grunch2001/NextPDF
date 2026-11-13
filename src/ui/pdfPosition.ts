/**
 * Where a file was last viewed on this device: the page at the top of the visible area and
 * how far down that page the view was (0..1). Stored relative to the page instead of in
 * pixels so that it still fits after the zoom changed.
 */
export interface PdfPosition {
  page: number;
  off: number;
}

const KEY = 'nextpdf.positions';
/** Only the most recently viewed files are remembered. */
const MAX_ENTRIES = 300;

function readAll(): Record<string, PdfPosition> {
  try {
    const raw = localStorage.getItem(KEY);
    const v = raw ? (JSON.parse(raw) as unknown) : null;
    return v && typeof v === 'object' ? (v as Record<string, PdfPosition>) : {};
  } catch {
    return {};
  }
}

export function loadPdfPosition(key: string): PdfPosition | null {
  const p = readAll()[key];
  return p && Number.isFinite(p.page) && Number.isFinite(p.off) ? p : null;
}

export function savePdfPosition(key: string, pos: PdfPosition): void {
  const all = readAll();
  delete all[key];
  all[key] = pos; // insertion order = recency
  const ids = Object.keys(all);
  for (const id of ids.slice(0, Math.max(0, ids.length - MAX_ENTRIES))) delete all[id];
  try {
    localStorage.setItem(KEY, JSON.stringify(all));
  } catch {
    // storage full or unavailable: the position is a convenience only
  }
}

/** The file was saved under another name ("Speichern unter"): its position goes along. */
export function movePdfPosition(from: string, to: string): void {
  const p = loadPdfPosition(from);
  if (p) savePdfPosition(to, p);
}
