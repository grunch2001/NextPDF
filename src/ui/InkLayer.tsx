import { memo, useMemo } from 'react';
import type { InkElement } from '../model/types';
import { HIGHLIGHTER_OPACITY, inkGeometry } from '../ink/render';
import { useDoc } from '../state/doc';

const InkPath = memo(function InkPath({ el }: { el: InkElement }) {
  const geo = inkGeometry(el);
  // data-id: the live canvas keeps a finished stroke until its path is here
  if (geo.mode === 'fill') return <path className="ink" data-id={el.id} d={geo.d} fill={el.color} />;
  return (
    <path
      className="ink"
      data-id={el.id}
      d={geo.d}
      fill="none"
      stroke={el.color}
      strokeWidth={el.size}
      strokeLinecap="round"
      strokeLinejoin="round"
      opacity={el.tool === 'highlighter' ? HIGHLIGHTER_OPACITY : 1}
    />
  );
});

/** The strokes as SVG above the pages (the pages stay white in dark mode, so ink keeps its colour). */
export const InkLayer = memo(function InkLayer({ width, height }: { width: number; height: number }) {
  const elements = useDoc((s) => s.elements);
  const strokes = useMemo(
    () =>
      Object.values(elements)
        .filter((e): e is InkElement => e.type === 'ink')
        .sort((a, b) => (a.tool === 'highlighter' ? 0 : 1) - (b.tool === 'highlighter' ? 0 : 1) || a.z - b.z),
    [elements],
  );
  return (
    <svg className="ink-layer" width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
      {strokes.map((s) => (
        <InkPath key={s.id} el={s} />
      ))}
    </svg>
  );
});
