import type { PDFDocument, PDFObject, PDFPage, PDFRef as PDFRefT, PDFDict as PDFDictT } from '@cantoo/pdf-lib';
import type { ID, InkElement, PdfPageBox } from '../model/types';
import { decodeUtf8, encodeUtf8 } from '../model/util';
import { axesPolylines, strokeBounds, strokeRuns } from '../ink/geometry';
import { DIRECT_TOLERANCE, directShapes } from '../ink/direct';
import { freehandOutline, HIGHLIGHTER_OPACITY } from '../ink/render';
import { applyMatrix, displayToUser, elementPage, fromPageLocal, invertMatrix, pdfLayout, PX_PER_PT, relayout, sameLayout, toPageLocal, type Matrix } from './layout';

/**
 * Strokes are stored in the PDF as standard Ink annotations with an appearance stream, so every
 * PDF viewer shows them. Each one also carries the original stroke as JSON (key /NextNote), so it
 * can be read back unchanged (pressure, exact points). The format is NextNote's: a PDF annotated
 * in NextNote can be edited here and the other way round. NextNote's text boxes and pictures are
 * left in the file as they are (pdf.js shows them), like the annotations of other apps.
 */

type PdfLib = typeof import('@cantoo/pdf-lib');
let libPromise: Promise<PdfLib> | null = null;
export const loadPdfLib = () => (libPromise ??= import('@cantoo/pdf-lib'));

/** Values as accepted by PDFContext.obj() (strings become names). */
type Literal = PDFObject | string | number | boolean | Literal[] | LiteralDict;
type LiteralDict = { [key: string]: Literal };

const MARK = 'nextnote:';
const DATA_KEY = 'NextNote';
const FORMAT = 1;
/** Tombstones are kept this long, so that NextNote on another device does not bring a deleted stroke back. */
const TOMBSTONE_MAX_AGE = 120 * 24 * 3600 * 1000;

export interface ReadResult {
  /** The file without the strokes, null if it had none (then the original is that file). */
  clean: Uint8Array | null;
  pages: PdfPageBox[];
  /** Strokes in the coordinates of the stacked page layout (see layout.ts). */
  elements: InkElement[];
  tombstones: Record<ID, number>;
  /** Identifies the file without annotations (NextNote uses it to keep its copy when only annotations changed). */
  baseId: string | null;
}

/** Thrown when a PDF cannot be opened for writing (e.g. a password is needed). */
export class PdfAccessError extends Error {}

interface PageInfo {
  box: PdfPageBox;
  toUser: Matrix;
}

/** UTF-8 bytes of a JSON value (copied, so pdf-lib recognises the array in every JS realm). */
const jsonBytes = (v: unknown) => new Uint8Array(encodeUtf8(JSON.stringify(v)));

const r2 = (v: number) => Math.round(v * 100) / 100;
const num = (v: number) => {
  const r = r2(v);
  return Object.is(r, -0) ? '0' : String(r);
};

/** The first bytes of an object as written to the file. */
function headOf(obj: PDFObject): string {
  const bytes = new Uint8Array(obj.sizeInBytes());
  obj.copyBytesInto(bytes, 0);
  return String.fromCharCode(...bytes.subarray(0, 400));
}

async function openDoc(lib: PdfLib, bytes: Uint8Array): Promise<PDFDocument> {
  try {
    // an empty password opens files that are only protected against changes (common for lecture notes)
    const doc = await lib.PDFDocument.load(bytes, { password: '', updateMetadata: false, throwOnInvalidObject: false });
    // Old cross-reference streams would be written again (a fresh one is written anyway). In a
    // decrypted file they still name the encryption, and the saved file could not be opened.
    const { PDFName, PDFRawStream, PDFInvalidObject, PDFDict } = lib;
    const decrypted = (doc.context as unknown as { isDecrypted?: boolean }).isDecrypted;
    for (const [ref, obj] of doc.context.enumerateIndirectObjects()) {
      const xref =
        (obj instanceof PDFRawStream && obj.dict.get(PDFName.of('Type')) === PDFName.of('XRef')) ||
        (obj instanceof PDFInvalidObject && /\/Type\s*\/XRef/.test(headOf(obj)));
      const encryptDict = decrypted && obj instanceof PDFDict && obj.get(PDFName.of('Filter')) === PDFName.of('Standard') && obj.has(PDFName.of('O'));
      if (xref || encryptDict) doc.context.delete(ref);
    }
    return doc;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (/password|encrypt/i.test(msg)) throw new PdfAccessError('Die PDF ist mit einem Passwort geschützt.');
    throw new PdfAccessError(`Die PDF konnte nicht gelesen werden (${msg}).`);
  }
}

function pageInfo(page: PDFPage): PageInfo {
  const norm = (r: { x: number; y: number; width: number; height: number }) => ({
    x0: Math.min(r.x, r.x + r.width),
    y0: Math.min(r.y, r.y + r.height),
    x1: Math.max(r.x, r.x + r.width),
    y1: Math.max(r.y, r.y + r.height),
  });
  const media = norm(page.getMediaBox());
  const crop = norm(page.getCropBox());
  // like pdf.js: the crop box, clipped to the media box
  let box = { x0: Math.max(crop.x0, media.x0), y0: Math.max(crop.y0, media.y0), x1: Math.min(crop.x1, media.x1), y1: Math.min(crop.y1, media.y1) };
  if (box.x1 - box.x0 < 1 || box.y1 - box.y0 < 1) box = media;
  const rotate = (((page.getRotation().angle % 360) + 360) % 360) as number;
  const swap = rotate === 90 || rotate === 270;
  const wPt = box.x1 - box.x0;
  const hPt = box.y1 - box.y0;
  return {
    box: { w: r2((swap ? hPt : wPt) * PX_PER_PT), h: r2((swap ? wPt : hPt) * PX_PER_PT) },
    toUser: displayToUser(box, rotate),
  };
}

/** Page sizes of a PDF (without reading annotations). */
export async function readPdfPages(bytes: Uint8Array): Promise<PdfPageBox[]> {
  const lib = await loadPdfLib();
  const doc = await openDoc(lib, bytes);
  return doc.getPages().map((p) => pageInfo(p).box);
}

function userRect(m: Matrix, x: number, y: number, w: number, h: number): number[] {
  const pts = [applyMatrix(m, x, y), applyMatrix(m, x + w, y), applyMatrix(m, x, y + h), applyMatrix(m, x + w, y + h)];
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)].map(r2);
}

function readStreamBytes(lib: PdfLib, obj: PDFObject | undefined, decode: boolean): Uint8Array | null {
  if (!(obj instanceof lib.PDFRawStream)) return null;
  if (!decode) return obj.contents;
  try {
    return lib.decodePDFRawStream(obj).decode();
  } catch {
    return null;
  }
}

function textOf(lib: PdfLib, obj: PDFObject | undefined): string | null {
  if (obj instanceof lib.PDFString || obj instanceof lib.PDFHexString) return obj.decodeText();
  return null;
}

/** All objects reachable from an annotation, except its page. */
function collectRefs(lib: PdfLib, doc: PDFDocument, obj: PDFObject | undefined, out: Set<PDFRefT>) {
  if (!obj) return;
  if (obj instanceof lib.PDFRef) {
    if (out.has(obj)) return;
    out.add(obj);
    collectRefs(lib, doc, doc.context.lookup(obj), out);
  } else if (obj instanceof lib.PDFDict) {
    for (const [key, value] of obj.entries()) {
      if (key === lib.PDFName.of('P') || key === lib.PDFName.of('Parent')) continue;
      collectRefs(lib, doc, value, out);
    }
  } else if (obj instanceof lib.PDFArray) {
    for (let i = 0; i < obj.size(); i++) collectRefs(lib, doc, obj.get(i), out);
  } else if (obj instanceof lib.PDFStream) {
    collectRefs(lib, doc, obj.dict, out);
  }
}

// ------------------------------------------------------------------ reading

export async function readAnnotatedPdf(bytes: Uint8Array): Promise<ReadResult> {
  const lib = await loadPdfLib();
  const doc = await openDoc(lib, bytes);
  const { PDFName, PDFArray, PDFDict, PDFRef } = lib;
  const pages = doc.getPages();
  const infos = pages.map(pageInfo);
  const slots = pdfLayout(infos.map((i) => i.box)).slots;
  const elements: InkElement[] = [];
  const garbage = new Set<PDFRefT>();
  let changed = false;

  pages.forEach((page, pi) => {
    const annots = page.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
    if (!annots) return;
    const keep: PDFObject[] = [];
    let removed = false;
    for (let i = 0; i < annots.size(); i++) {
      const raw = annots.get(i);
      const dict = raw instanceof PDFRef ? doc.context.lookupMaybe(raw, PDFDict) : raw instanceof PDFDict ? raw : undefined;
      const name = dict ? textOf(lib, dict.lookup(PDFName.of('NM'))) : null;
      const parsed = dict && name?.startsWith(MARK) ? parseAnnotation(lib, dict, name.slice(MARK.length), infos[pi], i) : null;
      if (!parsed) {
        keep.push(raw);
        continue;
      }
      elements.push(fromPageLocal(parsed, slots[pi]));
      collectRefs(lib, doc, raw, garbage);
      removed = true;
    }
    if (removed) {
      changed = true;
      if (keep.length) page.node.set(PDFName.of('Annots'), doc.context.obj(keep));
      else page.node.delete(PDFName.of('Annots'));
    }
  });

  let tombstones: Record<ID, number> = {};
  let baseId: string | null = null;
  const meta = doc.catalog.lookupMaybe(PDFName.of(DATA_KEY), PDFDict);
  if (meta) {
    baseId = textOf(lib, meta.lookup(PDFName.of('Base')));
    const json = readStreamBytes(lib, meta.lookup(PDFName.of('Tombstones')), true);
    try {
      const v = json ? JSON.parse(decodeUtf8(json)) : null;
      if (v && typeof v === 'object') for (const [k, t] of Object.entries(v)) if (typeof t === 'number') tombstones[k] = t;
    } catch {
      tombstones = {};
    }
    collectRefs(lib, doc, doc.catalog.get(PDFName.of(DATA_KEY)), garbage);
    doc.catalog.delete(PDFName.of(DATA_KEY));
    changed = true;
  }

  let clean: Uint8Array | null = null;
  if (changed) {
    for (const ref of garbage) doc.context.delete(ref);
    clean = await doc.save({ updateFieldAppearances: false, addDefaultPage: false });
  }
  return { clean, pages: infos.map((i) => i.box), elements, tombstones, baseId };
}

interface StoredData {
  v: number;
  el: InkElement;
  /** /Rect at the time of writing: if another app moved the annotation, the stroke follows. */
  rect?: number[];
}

function validInk(e: unknown): e is InkElement {
  if (!e || typeof e !== 'object') return false;
  const o = e as Record<string, unknown>;
  return o.type === 'ink' && typeof o.id === 'string' && typeof o.updatedAt === 'number' && Array.isArray(o.pts) && typeof o.color === 'string';
}

/** The stroke of one of our annotations; null for NextNote's text boxes and pictures, which stay in the file. */
function parseAnnotation(lib: PdfLib, dict: PDFDictT, id: string, info: PageInfo, index: number): InkElement | null {
  const { PDFName, PDFArray, PDFNumber } = lib;
  const rectArr = dict.lookupMaybe(PDFName.of('Rect'), PDFArray);
  const rect = rectArr ? rectArr.asArray().map((v) => (v instanceof PDFNumber ? v.asNumber() : 0)) : null;
  const toDisplay = invertMatrix(info.toUser);
  const json = readStreamBytes(lib, dict.lookup(PDFName.of(DATA_KEY)), true);
  if (json) {
    let data: StoredData | null = null;
    try {
      data = JSON.parse(decodeUtf8(json)) as StoredData;
    } catch {
      data = null;
    }
    const raw = data?.el as unknown as { type?: unknown } | undefined;
    if (raw && raw.type !== 'ink') return null;
    if (data && validInk(data.el) && data.el.id === id) {
      let el = data.el;
      if (typeof el.z !== 'number') el = { ...el, z: el.updatedAt };
      // moved in another PDF app (same size, other place): follow it
      if (rect && data.rect?.length === 4) {
        const dx = rect[0] - data.rect[0];
        const dy = rect[1] - data.rect[1];
        const sameSize = Math.abs(rect[2] - rect[0] - (data.rect[2] - data.rect[0])) < 0.5 && Math.abs(rect[3] - rect[1] - (data.rect[3] - data.rect[1])) < 0.5;
        if (sameSize && (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5)) {
          const [u, v] = [toDisplay[0] * dx + toDisplay[2] * dy, toDisplay[1] * dx + toDisplay[3] * dy];
          el = moveBy(el, u, v);
        }
      }
      return el;
    }
  }
  // the data got lost (e.g. another app rewrote the annotation): rebuild what we can
  if (dict.lookup(PDFName.of('Subtype')) !== PDFName.of('Ink')) return null;
  const color = dict.lookupMaybe(PDFName.of('C'), PDFArray)?.asArray().map((v) => (v instanceof PDFNumber ? v.asNumber() : 0));
  const hex = color && color.length === 3 ? '#' + color.map((c) => Math.round(Math.min(1, Math.max(0, c)) * 255).toString(16).padStart(2, '0')).join('') : '#000000';
  const lists = dict.lookupMaybe(PDFName.of('InkList'), PDFArray);
  const bs = dict.lookupMaybe(PDFName.of('BS'), lib.PDFDict);
  const w = bs?.lookupMaybe(PDFName.of('W'), PDFNumber)?.asNumber() ?? 1.5;
  const first = lists?.lookupMaybe(0, PDFArray);
  if (!first) return null;
  const nums = first.asArray().map((v) => (v instanceof PDFNumber ? v.asNumber() : 0));
  const pts: number[] = [];
  for (let i = 0; i + 1 < nums.length; i += 2) {
    const [u, v] = applyMatrix(toDisplay, nums[i], nums[i + 1]);
    pts.push(r2(u), r2(v), 0.5);
  }
  if (pts.length < 3) return null;
  return { id, type: 'ink', tool: 'pen', color: hex, size: r2(w * PX_PER_PT), pts, sim: true, z: index, updatedAt: 1 };
}

function moveBy(el: InkElement, dx: number, dy: number): InkElement {
  const pts = el.pts.slice();
  for (let i = 0; i < pts.length; i += 3) {
    pts[i] = r2(pts[i] + dx);
    pts[i + 1] = r2(pts[i + 1] + dy);
  }
  return { ...el, pts };
}

// ------------------------------------------------------------------ writing

/** Draw order: highlighter under pen (like on screen). */
const layer = (el: InkElement) => (el.tool === 'highlighter' ? 0 : 1);

type RGB = [number, number, number];

/** "#rrggbb" / "#rgb" -> RGB in 0..1, black for anything else. */
function parseColor(input: string): RGB {
  const s = input.trim().toLowerCase();
  let m = /^#([0-9a-f]{3})$/.exec(s);
  if (m) return [0, 1, 2].map((i) => parseInt(m![1][i] + m![1][i], 16) / 255) as RGB;
  m = /^#([0-9a-f]{6})([0-9a-f]{2})?$/.exec(s);
  if (m) return [0, 2, 4].map((i) => parseInt(m![1].slice(i, i + 2), 16) / 255) as RGB;
  if (s === 'white') return [1, 1, 1];
  return [0, 0, 0];
}

const rgbOps = (c: RGB, stroke: boolean) => `${c.map(num).join(' ')} ${stroke ? 'RG' : 'rg'}`;

/** perfect-freehand outline -> closed path with the same smoothing as outlineToPath (quadratic curves as cubics). */
function outlineOps(points: number[][]): string {
  const len = points.length;
  if (len < 4) return '';
  const avg = (a: number[], b: number[]) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const quad = (p0: number[], c: number[], p1: number[]) =>
    `${num(p0[0] + (2 / 3) * (c[0] - p0[0]))} ${num(p0[1] + (2 / 3) * (c[1] - p0[1]))} ${num(p1[0] + (2 / 3) * (c[0] - p1[0]))} ${num(p1[1] + (2 / 3) * (c[1] - p1[1]))} ${num(p1[0])} ${num(p1[1])} c`;
  const out: string[] = [`${num(points[0][0])} ${num(points[0][1])} m`];
  let cur = avg(points[1], points[2]);
  let ctrl = points[1];
  out.push(quad(points[0], ctrl, cur));
  for (let i = 2; i < len - 1; i++) {
    const target = avg(points[i], points[i + 1]);
    ctrl = [2 * cur[0] - ctrl[0], 2 * cur[1] - ctrl[1]];
    out.push(quad(cur, ctrl, target));
    cur = target;
  }
  out.push('h f');
  return out.join('\n');
}

function polylineOps(pts: number[], stride: number): string {
  if (pts.length < 2) return '';
  const out = [`${num(pts[0])} ${num(pts[1])} m`];
  if (pts.length <= stride) out.push(`${num(pts[0] + 0.01)} ${num(pts[1] + 0.01)} l`);
  for (let i = stride; i + 1 < pts.length; i += stride) out.push(`${num(pts[i])} ${num(pts[i + 1])} l`);
  return out.join(' ');
}

function ellipseOps(cx: number, cy: number, rx: number, ry: number): string {
  const k = 0.5522847498;
  const ox = rx * k;
  const oy = ry * k;
  return [
    `${num(cx - rx)} ${num(cy)} m`,
    `${num(cx - rx)} ${num(cy - oy)} ${num(cx - ox)} ${num(cy - ry)} ${num(cx)} ${num(cy - ry)} c`,
    `${num(cx + ox)} ${num(cy - ry)} ${num(cx + rx)} ${num(cy - oy)} ${num(cx + rx)} ${num(cy)} c`,
    `${num(cx + rx)} ${num(cy + oy)} ${num(cx + ox)} ${num(cy + ry)} ${num(cx)} ${num(cy + ry)} c`,
    `${num(cx - ox)} ${num(cy + ry)} ${num(cx - rx)} ${num(cy + oy)} ${num(cx - rx)} ${num(cy)} c h`,
  ].join(' ');
}

/** Drawing operators of a stroke in page-local CSS pixels, and whether it needs transparency. */
function inkOps(el: InkElement): { ops: string; alpha: number } {
  const color = parseColor(el.color);
  const strokeStyle = `${rgbOps(color, true)} ${num(el.size)} w 1 J 1 j`;
  if (el.shape) {
    const [x1, y1, , x2 = x1, y2 = y1] = el.pts;
    let path = '';
    switch (el.shape) {
      case 'line':
        path = `${num(x1)} ${num(y1)} m ${num(x2)} ${num(y2)} l`;
        break;
      case 'arrow': {
        const ang = Math.atan2(y2 - y1, x2 - x1);
        const head = Math.max(10, el.size * 4);
        const a1 = ang + Math.PI - 0.45;
        const a2 = ang + Math.PI + 0.45;
        path =
          `${num(x1)} ${num(y1)} m ${num(x2)} ${num(y2)} l ` +
          `${num(x2 + head * Math.cos(a1))} ${num(y2 + head * Math.sin(a1))} m ${num(x2)} ${num(y2)} l ${num(x2 + head * Math.cos(a2))} ${num(y2 + head * Math.sin(a2))} l`;
        break;
      }
      case 'rect':
        path = `${num(Math.min(x1, x2))} ${num(Math.min(y1, y2))} ${num(Math.abs(x2 - x1))} ${num(Math.abs(y2 - y1))} re`;
        break;
      case 'ellipse':
        path = ellipseOps((x1 + x2) / 2, (y1 + y2) / 2, Math.abs(x2 - x1) / 2, Math.abs(y2 - y1) / 2);
        break;
      case 'axes1':
      case 'axes2':
      case 'axes4':
        path = axesPolylines(el)
          .map((line) => polylineOps(line, 2))
          .join(' ');
        break;
      default:
        path = polylineOps(el.pts, 3);
    }
    return { ops: `${strokeStyle}\n${path} S`, alpha: 1 };
  }
  if (el.tool === 'highlighter') return { ops: `${strokeStyle}\n${polylineOps(el.pts, 3)} S`, alpha: HIGHLIGHTER_OPACITY };
  if (el.direct) {
    const { discs, quads } = directShapes(el.pts, el.size, !!el.sim, DIRECT_TOLERANCE);
    const parts: string[] = [];
    for (let i = 0; i < discs.length; i += 3) parts.push(ellipseOps(discs[i], discs[i + 1], discs[i + 2], discs[i + 2]));
    // ellipseOps runs the other way round than the quads: reversed, all shapes add up under the nonzero rule
    for (let i = 0; i < quads.length; i += 8) {
      parts.push(`${num(quads[i + 6])} ${num(quads[i + 7])} m ${num(quads[i + 4])} ${num(quads[i + 5])} l ${num(quads[i + 2])} ${num(quads[i + 3])} l ${num(quads[i])} ${num(quads[i + 1])} l h`);
    }
    return { ops: `${rgbOps(color, false)}\n${parts.join(' ')} f`, alpha: 1 };
  }
  const outline = freehandOutline(el.pts, el.size, { uniform: !!el.sim, last: true });
  if (outline.length < 4) {
    const r = el.size / 2;
    return { ops: `${rgbOps(color, false)} ${ellipseOps(el.pts[0], el.pts[1], r, r)} f`, alpha: 1 };
  }
  return { ops: `${rgbOps(color, false)}\n${outlineOps(outline)}`, alpha: 1 };
}

/** Old tombstones go, so that the list does not grow forever. */
export function pruneTombstones(tombstones: Record<ID, number>, nowTs: number): Record<ID, number> {
  const out: Record<ID, number> = {};
  for (const [id, t] of Object.entries(tombstones)) if (nowTs - t < TOMBSTONE_MAX_AGE) out[id] = t;
  return out;
}

/** Writes the strokes into the file without strokes (ReadResult.clean, or the original file if it had none). */
export async function writeAnnotatedPdf(
  clean: Uint8Array,
  storedPages: PdfPageBox[],
  body: { elements: Record<ID, InkElement>; tombstones: Record<ID, number>; baseId?: string | null },
): Promise<Uint8Array> {
  const lib = await loadPdfLib();
  const doc = await openDoc(lib, clean);
  const { PDFName, PDFArray, PDFString, PDFHexString } = lib;
  const ctx = doc.context;
  const pages = doc.getPages();
  const infos = pages.map(pageInfo);
  const boxes = infos.map((i) => i.box);
  const slots = pdfLayout(boxes).slots;
  let elements = Object.values(body.elements);
  if (!sameLayout(storedPages, boxes)) elements = relayout(elements, storedPages, boxes);
  elements.sort((a, b) => layer(a) - layer(b) || a.z - b.z || (a.id < b.id ? -1 : 1));

  for (const el of elements) {
    if (!slots.length) break;
    const pi = elementPage(el, slots);
    const page = pages[pi];
    const { toUser } = infos[pi];
    const local = toPageLocal(el, slots[pi]);
    const cm = `${toUser.map(num).join(' ')} cm`;
    const resources: LiteralDict = {};
    const { ops, alpha } = inkOps(local);
    let content = ops;
    if (alpha < 1) {
      resources.ExtGState = { G0: { CA: alpha, ca: alpha } };
      content = `/G0 gs\n${ops}`;
    }
    const b = strokeBounds(local);
    const pad = local.size / 2 + 2;
    const rect = userRect(toUser, b.x - pad, b.y - pad, b.w + 2 * pad, b.h + 2 * pad);
    const runs = local.shape ? strokeRuns(local) : [local.pts.filter((_, i) => i % 3 !== 2)];
    const inkList = runs.map((run) => {
      const arr: number[] = [];
      for (let i = 0; i + 1 < run.length; i += 2) arr.push(...applyMatrix(toUser, run[i], run[i + 1]).map(r2));
      return arr;
    });
    const ap = ctx.flateStream(`q ${cm}\n${content}\nQ`, { Type: 'XObject', Subtype: 'Form', BBox: rect, Resources: resources });
    const data: StoredData = { v: FORMAT, el: local, rect };
    const annot = ctx.obj({
      Type: 'Annot',
      Subtype: 'Ink',
      Rect: rect,
      F: 4,
      P: page.ref,
      NM: PDFString.of(MARK + el.id),
      M: PDFString.fromDate(new Date(el.updatedAt > 1 ? el.updatedAt : Date.now())),
      T: PDFHexString.fromText('NextPDF'),
      AP: { N: ctx.register(ap) },
      [DATA_KEY]: ctx.register(ctx.flateStream(jsonBytes(data))),
      InkList: inkList,
      C: parseColor(local.color).map(r2),
      BS: { W: r2(local.size / PX_PER_PT), S: 'S' },
    });
    const ref = ctx.register(annot);
    const annots = page.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
    if (annots) annots.push(ref);
    else page.node.set(PDFName.of('Annots'), ctx.obj([ref]));
  }

  const tomb = ctx.register(ctx.flateStream(jsonBytes(body.tombstones)));
  doc.catalog.set(PDFName.of(DATA_KEY), ctx.obj({ V: FORMAT, Tombstones: tomb, ...(body.baseId ? { Base: PDFString.of(body.baseId) } : {}) }));
  return doc.save({ updateFieldAppearances: false, addDefaultPage: false });
}
