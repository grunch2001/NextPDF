export type ID = string;

/** Size of a PDF page as displayed (rotation applied) in CSS pixels at 100 %. */
export interface PdfPageBox {
  w: number;
  h: number;
}

/** axes1: first quadrant, axes2: positive x with positive and negative y, axes4: all four quadrants. */
export type ShapeKind = 'line' | 'arrow' | 'rect' | 'ellipse' | 'axes1' | 'axes2' | 'axes4' | 'poly';

/**
 * A stroke. The format is the one NextNote writes into PDF files, so a PDF annotated in one
 * app can be edited in the other. Shapes are not drawn in NextPDF but shown and kept.
 */
export interface InkElement {
  id: ID;
  type: 'ink';
  tool: 'pen' | 'highlighter';
  color: string;
  size: number;
  /** Flat list of x, y, pressure triples in the coordinates of the stacked pages (see pdf/layout.ts). */
  pts: number[];
  /** Written without pressure (mouse, finger, or the pressure setting off): even width. */
  sim?: boolean;
  /** Pen stroke drawn point by point without smoothing (see ink/direct.ts); older ones use perfect-freehand. */
  direct?: boolean;
  /** Geometric shape instead of freehand stroke. */
  shape?: ShapeKind;
  /** Stacking/creation order. */
  z: number;
  updatedAt: number;
}

/** The annotations of the open file. */
export interface DocBody {
  elements: Record<ID, InkElement>;
  /** Deleted strokes (id -> time), so that NextNote does not bring them back when it merges. */
  tombstones: Record<ID, number>;
}
