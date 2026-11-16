import type { JSONContent } from '@tiptap/core';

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

/** A text box (the format of NextNote's text containers). */
export interface TextElement {
  id: ID;
  type: 'text';
  /** Top left corner in the coordinates of the stacked pages. */
  x: number;
  y: number;
  /** Fixed width in page pixels, null = automatic width. */
  w: number | null;
  /** TipTap document. */
  doc: JSONContent;
  z: number;
  updatedAt: number;
  /** NextNote fields that NextPDF keeps as they are. */
  conflictOf?: ID;
  layout?: 'onenote';
}

export type PageElement = InkElement | TextElement;

/** The annotations of the open file. */
export interface DocBody {
  elements: Record<ID, PageElement>;
  /** Deleted strokes (id -> time), so that NextNote does not bring them back when it merges. */
  tombstones: Record<ID, number>;
}
