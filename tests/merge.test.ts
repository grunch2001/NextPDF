import { describe, expect, it } from 'vitest';
import type { InkElement } from '../src/model/types';
import { mergeStrokes } from '../src/model/merge';

const stroke = (id: string, updatedAt: number, color = '#000000'): InkElement => ({ id, type: 'ink', tool: 'pen', color, size: 2, pts: [1, 2, 0.5, 3, 4, 0.5], z: updatedAt, updatedAt });

describe('merging with a file another app changed', () => {
  it('keeps the strokes of both sides and the newer version of each', () => {
    const local = { elements: { a: stroke('a', 10), b: stroke('b', 30, '#ff0000') }, tombstones: {} };
    const remote = { elements: { b: stroke('b', 20, '#00ff00'), c: stroke('c', 15) }, tombstones: {} };
    const m = mergeStrokes(local, remote);
    expect(Object.keys(m.elements).sort()).toEqual(['a', 'b', 'c']);
    expect((m.elements.b as InkElement).color).toBe('#ff0000');
  });

  it('does not bring back what one side deleted later', () => {
    const local = { elements: { a: stroke('a', 10) }, tombstones: { c: 40 } };
    const remote = { elements: { a: stroke('a', 10), c: stroke('c', 15) }, tombstones: { a: 50 } };
    const m = mergeStrokes(local, remote);
    expect(m.elements).toEqual({});
    expect(m.tombstones).toEqual({ a: 50, c: 40 });
  });

  it('keeps a stroke changed after it was deleted elsewhere', () => {
    const m = mergeStrokes({ elements: { a: stroke('a', 60) }, tombstones: {} }, { elements: {}, tombstones: { a: 50 } });
    expect(Object.keys(m.elements)).toEqual(['a']);
    expect(m.tombstones).toEqual({});
  });
});
