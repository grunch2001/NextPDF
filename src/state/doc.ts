import { create } from 'zustand';
import type { JSONContent } from '@tiptap/core';
import type { ID, PageElement, TextElement } from '../model/types';
import { now } from '../model/util';
import { setLastInputKind } from '../editor/active';

/** id -> new state of the element, null = deleted. */
type Snapshot = Record<ID, PageElement | null>;

interface Op {
  before: Snapshot;
  after: Snapshot;
}

interface DocState {
  elements: Record<ID, PageElement>;
  tombstones: Record<ID, number>;
  undoStack: Op[];
  redoStack: Op[];
  /** A text box whose editor should take the focus once it is mounted. */
  focusRequest: { id: ID; clientX?: number; clientY?: number } | null;
}

/** The strokes and text boxes of the open file and their undo history. */
export const useDoc = create<DocState>(() => ({
  elements: {},
  tombstones: {},
  undoStack: [],
  redoStack: [],
  focusRequest: null,
}));

/** Freshly created, still empty text boxes: not saved until something is typed. */
export const draftTexts = new Set<ID>();

/** On-screen size (page units) of the text boxes, so that the PDF version gets the same size. */
export const measured = new Map<ID, { w: number; h: number }>();

const listeners = new Set<() => void>();
let batch: Op | null = null;

/** Called after every change of the annotations (the file session saves then). */
export function onDocChange(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

/** Applies element states (null = delete) without touching the undo history. */
function applySnapshot(snap: Snapshot, bumpTime = true) {
  useDoc.setState((s) => {
    const elements = { ...s.elements };
    const tombstones = { ...s.tombstones };
    const ts = now();
    for (const [id, el] of Object.entries(snap)) {
      if (el === null) {
        if (elements[id]) {
          delete elements[id];
          tombstones[id] = ts;
        }
      } else {
        elements[id] = bumpTime ? { ...el, updatedAt: ts } : el;
        delete tombstones[id];
      }
    }
    return { elements, tombstones };
  });
  listeners.forEach((cb) => cb());
}

function record(op: Op) {
  if (batch) {
    for (const [id, el] of Object.entries(op.before)) if (!(id in batch.before)) batch.before[id] = el;
    Object.assign(batch.after, op.after);
    return;
  }
  useDoc.setState((s) => ({ undoStack: [...s.undoStack.slice(-199), op], redoStack: [] }));
}

/** Undo/redo moves a text box back but keeps what was typed since (the editor has its own undo for that). */
function keepTyping(snap: Snapshot): Snapshot {
  const { elements } = useDoc.getState();
  const out: Snapshot = {};
  for (const [id, el] of Object.entries(snap)) {
    const cur = elements[id];
    out[id] = el && el.type === 'text' && cur?.type === 'text' ? { ...el, doc: cur.doc } : el;
  }
  return out;
}

function change(snap: Snapshot, undoable = true) {
  setLastInputKind('page');
  for (const id of Object.keys(snap)) if (snap[id] === null) draftTexts.delete(id);
  const { elements } = useDoc.getState();
  const before: Snapshot = {};
  for (const id of Object.keys(snap)) before[id] = elements[id] ?? null;
  applySnapshot(snap);
  if (undoable) {
    const after: Snapshot = {};
    const cur = useDoc.getState().elements;
    for (const id of Object.keys(snap)) after[id] = cur[id] ?? null;
    record({ before, after });
  }
}

export const docActions = {
  /** Shows the strokes of a newly opened file (no history). */
  reset(elements: Record<ID, PageElement>, tombstones: Record<ID, number>) {
    batch = null;
    draftTexts.clear();
    measured.clear();
    useDoc.setState({ elements, tombstones, undoStack: [], redoStack: [], focusRequest: null });
  },

  /** Takes over strokes merged with the file (after another app changed it), keeping the history. */
  replaceAll(elements: Record<ID, PageElement>, tombstones: Record<ID, number>) {
    // keep boxes that are still being written (they are not in the file yet)
    const cur = useDoc.getState().elements;
    const keep = { ...elements };
    for (const id of draftTexts) if (cur[id] && !tombstones[id]) keep[id] = cur[id];
    useDoc.setState({ elements: keep, tombstones });
  },

  add(els: PageElement[], undoable = true) {
    const snap: Snapshot = {};
    for (const el of els) snap[el.id] = el;
    change(snap, undoable);
  },

  /** Replace strokes by new versions (and remove others), e.g. after point-erasing. */
  replace(snap: Snapshot, undoable = true) {
    change(snap, undoable);
  },

  /** Changes some fields of elements (moving, resizing a text box). */
  update(patches: Record<ID, Partial<TextElement>>, undoable = true) {
    const { elements } = useDoc.getState();
    const snap: Snapshot = {};
    for (const [id, p] of Object.entries(patches)) {
      const el = elements[id];
      if (el) snap[id] = { ...el, ...p } as PageElement;
    }
    change(snap, undoable);
  },

  /** What was typed into a text box (not a step of the document's undo: the editor has its own). */
  setTextDoc(id: ID, doc: JSONContent) {
    const el = useDoc.getState().elements[id];
    if (!el || el.type !== 'text') return;
    draftTexts.delete(id);
    applySnapshot({ [id]: { ...el, doc } });
  },

  requestFocus(req: DocState['focusRequest']) {
    useDoc.setState({ focusRequest: req });
  },

  remove(ids: ID[], undoable = true) {
    const snap: Snapshot = {};
    for (const id of ids) snap[id] = null;
    change(snap, undoable);
  },

  beginBatch() {
    batch = { before: {}, after: {} };
  },

  endBatch() {
    const b = batch;
    batch = null;
    if (!b || Object.keys(b.after).length === 0) return;
    // drop no-ops (e.g. a piece created and erased in the same gesture)
    for (const id of Object.keys(b.after)) {
      if (b.before[id] === null && b.after[id] === null) {
        delete b.before[id];
        delete b.after[id];
      }
    }
    if (Object.keys(b.after).length) useDoc.setState((s) => ({ undoStack: [...s.undoStack.slice(-199), b], redoStack: [] }));
  },

  undo() {
    const s = useDoc.getState();
    const op = s.undoStack.at(-1);
    if (!op) return;
    useDoc.setState({ undoStack: s.undoStack.slice(0, -1), redoStack: [...s.redoStack, op] });
    setLastInputKind('page');
    applySnapshot(keepTyping(op.before));
  },

  redo() {
    const s = useDoc.getState();
    const op = s.redoStack.at(-1);
    if (!op) return;
    useDoc.setState({ redoStack: s.redoStack.slice(0, -1), undoStack: [...s.undoStack, op] });
    setLastInputKind('page');
    applySnapshot(keepTyping(op.after));
  },
};
