import { create } from 'zustand';
import type { PdfPageBox } from '../model/types';
import { newId, now } from '../model/util';
import { platform, ReadOnlyError, type FileRef } from '../platform';
import { PdfAccessError, pruneTombstones, readAnnotatedPdf, writeAnnotatedPdf, type ReadResult } from '../pdf/annotate';
import { pdfjsPageBoxes } from '../pdf/pdfjs';
import { relayout, sameLayout } from '../pdf/layout';
import { docActions, draftTexts, measured, onDocChange, useDoc } from './doc';
import { movePdfPosition } from '../ui/pdfPosition';
import { mergeStrokes } from '../model/merge';

/** Saving starts this long after the last change (and right away when the app goes to the background or closes). */
export const SAVE_DELAY_MS = 2000;

export type SaveState =
  /** Everything is in the file. */
  | { kind: 'saved' }
  /** Changes wait for the next save. */
  | { kind: 'pending' }
  | { kind: 'saving' }
  /** The source does not allow writing: "Speichern unter" is needed. */
  | { kind: 'readonly'; message: string }
  | { kind: 'error'; message: string };

interface SessionState {
  status: 'none' | 'loading' | 'open' | 'error';
  file: FileRef | null;
  error: string | null;
  pages: PdfPageBox[] | null;
  /** The file as pdf.js shows it: without our strokes (they are drawn on top). */
  renderBytes: Uint8Array | null;
  /** Bumped when renderBytes change, so that the pages are rendered again. */
  version: number;
  /** Why strokes cannot be added (e.g. password protected), null if they can. */
  locked: string | null;
  save: SaveState;
}

export const useSession = create<SessionState>(() => ({
  status: 'none',
  file: null,
  error: null,
  pages: null,
  renderBytes: null,
  version: 0,
  locked: null,
  save: { kind: 'saved' },
}));

// ------------------------------------------------------------------ recent files

export interface RecentFile {
  key: string;
  name: string;
  openedAt: number;
}

const RECENT_KEY = 'nextpdf.recent';
const RECENT_MAX = 15;

export function loadRecent(): RecentFile[] {
  try {
    const v = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]') as unknown;
    return Array.isArray(v) ? (v as RecentFile[]).filter((r) => r && typeof r.key === 'string' && typeof r.name === 'string') : [];
  } catch {
    return [];
  }
}

function storeRecent(list: RecentFile[]) {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, RECENT_MAX)));
  } catch {
    // only a convenience
  }
  useRecent.setState({ list: list.slice(0, RECENT_MAX) });
}

export const useRecent = create<{ list: RecentFile[] }>(() => ({ list: loadRecent() }));

function addRecent(ref: FileRef) {
  if (!ref.reopenable) return;
  storeRecent([{ key: ref.key, name: ref.name, openedAt: now() }, ...loadRecent().filter((r) => r.key !== ref.key)]);
}

export function forgetRecent(key: string) {
  storeRecent(loadRecent().filter((r) => r.key !== key));
}

// ------------------------------------------------------------------ the open file

/** What the file looked like when it was read or last written (see writeAnnotatedPdf). */
let clean: Uint8Array | null = null;
let storedPages: PdfPageBox[] = [];
let baseId: string | null = null;
let stamp: string | null = null;
/** Strokes changed since the last save started. */
let dirty = false;
let saving: Promise<void> | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
let openSeq = 0;

const setSave = (save: SaveState) => useSession.setState({ save });

onDocChange(() => {
  const s = useSession.getState();
  if (s.status !== 'open' || s.locked) return;
  dirty = true;
  if (s.save.kind === 'readonly') return; // waits for "Speichern unter"
  if (s.save.kind !== 'saving') setSave({ kind: 'pending' });
  schedule();
});

function schedule(ms = SAVE_DELAY_MS) {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = null;
    void saveNow();
  }, ms);
}

async function readPdf(bytes: Uint8Array): Promise<{ read: ReadResult | null; pages: PdfPageBox[]; locked: string | null }> {
  try {
    const read = await readAnnotatedPdf(bytes);
    return { read, pages: read.pages, locked: null };
  } catch (e) {
    if (!(e instanceof PdfAccessError)) throw e;
    // e.g. password protected: pdf.js may still show it, but nothing can be written into it
    const pages = await pdfjsPageBoxes(bytes).catch(() => null);
    if (!pages) throw e;
    return { read: null, pages, locked: `${e.message} Anmerkungen können nicht gespeichert werden.` };
  }
}

/** Takes over a newer version of the file that another app wrote (e.g. the Nextcloud client). */
async function takeOverExternal(file: FileRef, bytes: Uint8Array, newStamp: string | null) {
  const { read, pages } = await readPdf(bytes);
  if (useSession.getState().file?.key !== file.key) return;
  if (!read) return;
  const cur = useDoc.getState();
  let localElements = cur.elements;
  // the pages changed size: move our strokes along
  if (!sameLayout(storedPages, pages)) localElements = Object.fromEntries(relayout(Object.values(localElements), storedPages, pages).map((e) => [e.id, e]));
  const remote = { elements: Object.fromEntries(read.elements.map((e) => [e.id, e])), tombstones: read.tombstones };
  const merged = mergeStrokes({ elements: localElements, tombstones: cur.tombstones }, remote);
  clean = read.clean ?? bytes;
  storedPages = pages;
  baseId = read.baseId ?? baseId;
  stamp = newStamp;
  docActions.replaceAll(merged.elements, merged.tombstones);
  useSession.setState((s) => ({ pages, renderBytes: clean, version: s.version + 1 }));
}

/** The annotations as they go into the file: without text boxes nothing was typed into yet. */
function annotations() {
  const doc = useDoc.getState();
  let elements = doc.elements;
  if (draftTexts.size) {
    elements = { ...elements };
    for (const id of draftTexts) delete elements[id];
  }
  return { elements, tombstones: pruneTombstones(doc.tombstones, now()), baseId };
}

/** Writes the annotations into the file now (if anything changed). */
export async function saveNow(): Promise<void> {
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  // one save at a time; changes made meanwhile are saved right after
  while (saving) await saving;
  const s = useSession.getState();
  const file = s.file;
  if (!dirty || !file || s.status !== 'open' || s.locked || !clean) return;
  if (s.save.kind === 'readonly') return;
  dirty = false;
  setSave({ kind: 'saving' });
  saving = (async () => {
    try {
      // another app changed the file since we read or wrote it: take its strokes over first
      const current = await platform.stamp(file).catch(() => null);
      if (current && stamp && current !== stamp) {
        const r = await platform.read(file);
        await takeOverExternal(file, r.bytes, r.stamp);
      }
      baseId ??= newId();
      const bytes = await writeAnnotatedPdf(clean as Uint8Array, storedPages, annotations(), { measured });
      if (useSession.getState().file?.key !== file.key) return;
      const r = await platform.write(file, bytes);
      stamp = r.stamp;
      if (useSession.getState().file?.key === file.key) setSave(dirty ? { kind: 'pending' } : { kind: 'saved' });
    } catch (e) {
      dirty = true;
      if (useSession.getState().file?.key !== file.key) return;
      if (e instanceof ReadOnlyError) setSave({ kind: 'readonly', message: e.message });
      else setSave({ kind: 'error', message: e instanceof Error ? e.message : String(e) });
    }
  })();
  try {
    await saving;
  } finally {
    saving = null;
  }
  if (dirty && useSession.getState().save.kind === 'pending') schedule();
}

/** Whether the strokes are all in the file (after trying to save them). */
export async function flush(): Promise<boolean> {
  await saveNow();
  return !dirty;
}

/** "Speichern unter": writes the annotated PDF to a file the user chooses and continues there. */
export async function saveAs(): Promise<boolean> {
  const s = useSession.getState();
  if (!s.file || !clean) return false;
  const target = await platform.pickSaveAs(s.file.name);
  if (!target) return false;
  while (saving) await saving;
  try {
    baseId ??= newId();
    const bytes = await writeAnnotatedPdf(clean, storedPages, annotations(), { measured });
    const r = await platform.write(target, bytes);
    movePdfPosition(s.file.key, target.key);
    stamp = r.stamp;
    dirty = false;
    useSession.setState({ file: target, save: { kind: 'saved' } });
    addRecent(target);
    document.title = `${target.name} – NextPDF`;
    return true;
  } catch (e) {
    setSave({ kind: 'error', message: e instanceof Error ? e.message : String(e) });
    return false;
  }
}

/** Saves and closes the open file. Returns false if its changes could not be saved and the user keeps it open. */
export async function closeFile(confirmLoss: () => boolean | Promise<boolean> = () => true): Promise<boolean> {
  const s = useSession.getState();
  if (s.status === 'none') return true;
  if (!(await flush()) && !(await confirmLoss())) return false;
  openSeq++;
  clean = null;
  stamp = null;
  dirty = false;
  docActions.reset({}, {});
  useSession.setState({ status: 'none', file: null, error: null, pages: null, renderBytes: null, locked: null, save: { kind: 'saved' } });
  document.title = 'NextPDF';
  return true;
}

/** Opens a file (the open one is saved first). */
export async function openFile(ref: FileRef, confirmLoss?: () => boolean | Promise<boolean>): Promise<void> {
  if (useSession.getState().file?.key === ref.key && useSession.getState().status === 'open') return;
  if (!(await closeFile(confirmLoss))) return;
  const seq = ++openSeq;
  useSession.setState({ status: 'loading', file: ref, error: null });
  document.title = `${ref.name} – NextPDF`;
  try {
    const { bytes, stamp: st } = await platform.read(ref);
    const { read, pages, locked } = await readPdf(bytes);
    if (seq !== openSeq) return;
    clean = read?.clean ?? bytes;
    storedPages = pages;
    baseId = read?.baseId ?? null;
    stamp = st;
    dirty = false;
    docActions.reset(Object.fromEntries((read?.elements ?? []).map((e) => [e.id, e])), read?.tombstones ?? {});
    useSession.setState((s) => ({ status: 'open', pages, renderBytes: clean, version: s.version + 1, locked, save: { kind: 'saved' } }));
    addRecent(ref);
  } catch (e) {
    if (seq !== openSeq) return;
    useSession.setState({ status: 'error', error: e instanceof Error ? e.message : String(e) });
  }
}

/** The app is in front again: another app may have changed the file meanwhile. */
export async function checkExternalChange(): Promise<void> {
  const s = useSession.getState();
  const file = s.file;
  if (s.status !== 'open' || !file || s.locked || saving || dirty) return;
  const current = await platform.stamp(file).catch(() => null);
  if (!current || !stamp || current === stamp) return;
  try {
    const r = await platform.read(file);
    if (useSession.getState().file?.key === file.key && !dirty && !saving) await takeOverExternal(file, r.bytes, r.stamp);
  } catch {
    // keep what is shown; the next save tries again
  }
}
