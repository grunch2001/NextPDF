import { create } from 'zustand';
import type { ID, InkElement } from '../model/types';
import { now } from '../model/util';

/** id -> new state of the stroke, null = deleted. */
type Snapshot = Record<ID, InkElement | null>;

interface Op {
  before: Snapshot;
  after: Snapshot;
}

interface DocState {
  elements: Record<ID, InkElement>;
  tombstones: Record<ID, number>;
  undoStack: Op[];
  redoStack: Op[];
}

/** The strokes of the open file and their undo history. */
export const useDoc = create<DocState>(() => ({
  elements: {},
  tombstones: {},
  undoStack: [],
  redoStack: [],
}));

const listeners = new Set<() => void>();
let batch: Op | null = null;

/** Called after every change of the strokes (the file session saves then). */
export function onDocChange(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

/** Applies stroke states (null = delete) without touching the undo history. */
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

function change(snap: Snapshot, undoable = true) {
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
  reset(elements: Record<ID, InkElement>, tombstones: Record<ID, number>) {
    batch = null;
    useDoc.setState({ elements, tombstones, undoStack: [], redoStack: [] });
  },

  /** Takes over strokes merged with the file (after another app changed it), keeping the history. */
  replaceAll(elements: Record<ID, InkElement>, tombstones: Record<ID, number>) {
    useDoc.setState({ elements, tombstones });
  },

  add(els: InkElement[], undoable = true) {
    const snap: Snapshot = {};
    for (const el of els) snap[el.id] = el;
    change(snap, undoable);
  },

  /** Replace strokes by new versions (and remove others), e.g. after point-erasing. */
  replace(snap: Snapshot, undoable = true) {
    change(snap, undoable);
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
    applySnapshot(op.before);
  },

  redo() {
    const s = useDoc.getState();
    const op = s.redoStack.at(-1);
    if (!op) return;
    useDoc.setState({ redoStack: s.redoStack.slice(0, -1), undoStack: [...s.undoStack, op] });
    applySnapshot(op.after);
  },
};
