import type { ID, PageElement } from './types';

/** Merges the annotations of two versions of the file: the newer version of each one wins, deleted stays deleted. */
export function mergeStrokes(
  local: { elements: Record<ID, PageElement>; tombstones: Record<ID, number> },
  remote: { elements: Record<ID, PageElement>; tombstones: Record<ID, number> },
): { elements: Record<ID, PageElement>; tombstones: Record<ID, number> } {
  const tombstones: Record<ID, number> = { ...remote.tombstones };
  for (const [id, t] of Object.entries(local.tombstones)) tombstones[id] = Math.max(t, tombstones[id] ?? 0);
  const elements: Record<ID, PageElement> = {};
  for (const id of new Set([...Object.keys(local.elements), ...Object.keys(remote.elements)])) {
    const a = local.elements[id];
    const b = remote.elements[id];
    const el = !a ? b : !b ? a : b.updatedAt > a.updatedAt ? b : a;
    if ((tombstones[id] ?? 0) >= el.updatedAt) continue;
    elements[id] = el;
    delete tombstones[id];
  }
  return { elements, tombstones };
}
