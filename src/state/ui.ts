import { create } from 'zustand';
import { persist } from 'zustand/middleware';

/**
 * 'hand': scroll and zoom only (the S Pen still draws if "Stift zeichnet immer" is on).
 * 'text': a tap on a page puts a text box there.
 */
export type Tool = 'hand' | 'pen' | 'highlighter' | 'eraser' | 'text';

export interface PenPreset {
  color: string;
  size: number;
}

export const INK_TOOLS: ReadonlySet<Tool> = new Set(['pen', 'highlighter', 'eraser']);

export const MIN_ZOOM = 0.25;
export const MAX_ZOOM = 5;

interface UIState {
  tool: Tool;
  pens: PenPreset[];
  penIndex: number;
  highlighters: PenPreset[];
  highlighterIndex: number;
  eraserMode: 'stroke' | 'point';
  eraserSize: number;
  zoom: number;

  setTool(tool: Tool): void;
  setPen(index: number, preset?: Partial<PenPreset>): void;
  setHighlighter(index: number, preset?: Partial<PenPreset>): void;
  setZoom(zoom: number): void;
}

const DEFAULT_PENS: PenPreset[] = [
  { color: '#000000', size: 2.5 },
  { color: '#1976D2', size: 2.5 },
  { color: '#D32F2F', size: 2.5 },
  { color: '#388E3C', size: 2.5 },
];

export const useUI = create<UIState>()(
  persist(
    (set, get) => ({
      tool: 'hand',
      pens: DEFAULT_PENS,
      penIndex: 0,
      highlighters: [
        { color: '#FFF200', size: 16 },
        { color: '#7CFC00', size: 16 },
        { color: '#FF4FD8', size: 16 },
      ],
      highlighterIndex: 0,
      eraserMode: 'stroke',
      eraserSize: 16,
      zoom: 1,

      setTool(tool) {
        set({ tool });
      },
      setPen(index, preset) {
        const pens = get().pens.slice();
        if (preset) pens[index] = { ...pens[index], ...preset };
        set({ pens, penIndex: index, tool: 'pen' });
      },
      setHighlighter(index, preset) {
        const highlighters = get().highlighters.slice();
        if (preset) highlighters[index] = { ...highlighters[index], ...preset };
        set({ highlighters, highlighterIndex: index, tool: 'highlighter' });
      },
      setZoom(zoom) {
        set({ zoom: Math.round(Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom)) * 100) / 100 });
      },
    }),
    {
      name: 'nextpdf.ui',
      version: 1,
      partialize: (s) => ({
        tool: s.tool,
        pens: s.pens,
        penIndex: s.penIndex,
        highlighters: s.highlighters,
        highlighterIndex: s.highlighterIndex,
        eraserMode: s.eraserMode,
        eraserSize: s.eraserSize,
        zoom: s.zoom,
      }),
    },
  ),
);
