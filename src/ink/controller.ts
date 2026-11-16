import { flushSync } from 'react-dom';
import type { ID, InkElement } from '../model/types';
import { newId, now } from '../model/util';
import { platform } from '../platform';
import { docActions, useDoc } from '../state/doc';
import { blurEditor, editorsById } from '../editor/active';
import { useSettings } from '../state/settings';
import { INK_TOOLS, MAX_ZOOM, MIN_ZOOM, useUI, type Tool } from '../state/ui';
import { eraseFromStroke, strokeHit } from './geometry';
import { DIRECT_WIDTH, directPath, directShapes } from './direct';
import { nativeInk } from './nativeInk';
import { HIGHLIGHTER_OPACITY, inkGeometry, polylinePath } from './render';

export interface ControllerDeps {
  scroller: HTMLDivElement;
  page: HTMLDivElement;
  canvas: HTMLCanvasElement;
  /** Identifies the open file: a stroke finished after another file opened is dropped. */
  docKey(): string | null;
  /** False while strokes cannot be saved into the file (e.g. password protected): the pen only scrolls. */
  canDraw(): boolean;
  /** Puts a new text box at this page point. */
  createTextAt(x: number, y: number): void;
}

type DrawGesture = {
  kind: 'draw';
  pointerId: number;
  tool: 'pen' | 'highlighter';
  color: string;
  size: number;
  sim: boolean;
  pts: number[];
  predicted: number[];
  /** "Pen always draws" with the hand tool: a short tap is no stroke. */
  tapIsNoStroke: boolean;
  /** The native layer on Android draws the live stroke (see nativeInk.ts). */
  native: boolean;
  sx: number;
  sy: number;
  t0: number;
  moved: number;
};

type EraseGesture = {
  kind: 'erase';
  pointerId: number;
  x: number;
  y: number;
  r: number;
  mode: 'stroke' | 'point';
  /** The strokes as the eraser sees them: the document's, with this gesture's changes already applied. */
  live: Map<ID, InkElement>;
  /** Changes not yet in the document; they go in once per frame, not on every pointer event. */
  pending: Record<ID, InkElement | null>;
};

type Gesture =
  | DrawGesture
  | EraseGesture
  /** Mouse dragging the page (hand tool); a click without moving acts as a tap. */
  | { kind: 'mpan'; pointerId: number; lx: number; ly: number; sx: number; sy: number }
  /** Mouse or pen with the text tool: a tap puts a text box there. */
  | { kind: 'tap'; pointerId: number; sx: number; sy: number };

interface TouchPt {
  x: number;
  y: number;
  sx: number;
  sy: number;
  t0: number;
}

/** A finger or pen moving less than this (CSS px) and lifting soon is a tap. */
const TAP_SLOP = 8;
const TAP_MS = 600;

const PALM_MS = 700;
/** Chrome predicts up to 25 ms ahead, which overshoots in curves and snaps back; use only the near future. */
const PREDICT_MS = 12;
const PREDICT_MAX = 4;
/** Never wait longer than this for the SVG version of a finished stroke. */
const HANDOFF_MAX_MS = 1000;
/** The pen hovering over the app refreshes what the native ink layer knows about the page, at most this often. */
const NATIVE_SYNC_MS = 100;
/**
 * A highlighter stroke is semi-transparent: shown by the native layer and the page at once it looks
 * darker, shown by neither it flickers. The layer starts fading it out this many frames after the
 * page has it (measured on a Galaxy Tab S10 Lite).
 */
const MARKER_HANDOFF_FRAMES = 2;
/** Ctrl+wheel (and touchpad pinch on the desktop) commits the zoom this long after the last event. */
const WHEEL_ZOOM_COMMIT_MS = 160;
/** The speed of a fling is measured over this much of the last movement. */
const PAN_SPEED_WINDOW_MS = 80;

const clampZoom = (z: number) => Math.round(Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z)) * 100) / 100;
const isOwnPointer = (t: Element) => !!t.closest('[data-own-pointer], button, a[href], input, select');
/** Inside the text box being edited: the browser places the caret and selects text. */
const inFocusedText = (t: Element) => !!t.closest('.ProseMirror-focused');
const inText = (t: Element) => !!t.closest('.text-container');

/**
 * Pointer input on the PDF: pen, highlighter and eraser; scrolling and zooming with fingers,
 * mouse wheel and touchpad. The stroke being drawn is shown on a canvas above the page (or on
 * Android by a native low-latency layer) until the SVG layer of the page shows it.
 */
export class CanvasController {
  private gesture: Gesture | null = null;
  private touches = new Map<number, TouchPt>();
  private touchMode: 'idle' | 'pan' | 'pinch' = 'idle';
  /** The fingers zoomed since the first one came down (then lifting is no tap). */
  private wasPinch = false;
  private pinch0: { dist: number; zoom: number; px: number; py: number } | null = null;
  private lastPan = { x: 0, y: 0, t: 0 };
  /** Recent finger positions while panning (event time), for the speed when the finger lifts. */
  private panSamples: { t: number; x: number; y: number }[] = [];
  private inertiaRaf = 0;
  /** Finger movement not yet applied to the scroll position: applied once per frame. */
  private panDelta = { x: 0, y: 0 };
  private panRaf = 0;
  private renderRaf = 0;
  private lastPenTime = -1e9;
  private penDown = false;
  private rejectedUntil = 0;
  private hover: { x: number; y: number } | null = null;
  private ctx: CanvasRenderingContext2D;
  /** Finished strokes that stay on the canvas until their SVG version is in the page. */
  private handoff: { el: InkElement; t0: number }[] = [];
  /** The same for strokes on the native ink layer. */
  private nativeHandoff: { id: ID; seq: number; t0: number; marker: boolean; frames: number }[] = [];
  private lastNativeSync = -1e9;
  private nativeSyncRaf = 0;
  /**
   * Zooming in progress (pinch, Ctrl+wheel): the page is only scaled on screen by a transform of the
   * sizer, the zoom itself (rendering the pages again) is set once the gesture ends.
   */
  private preview: { z: number; cx: number; cy: number; px: number; py: number } | null = null;
  private wheelTimer: ReturnType<typeof setTimeout> | null = null;
  private unsubscribe: (() => void)[] = [];
  private destroyed = false;

  constructor(private d: ControllerDeps) {
    // not desynchronized: the canvas has to change in the same frame as the page, or finished strokes flicker
    this.ctx = d.canvas.getContext('2d') as CanvasRenderingContext2D;
    const s = d.scroller;
    s.addEventListener('pointerdown', this.onDown, { capture: true });
    s.addEventListener('pointermove', this.onMove);
    s.addEventListener('pointerup', this.onUp);
    s.addEventListener('pointercancel', this.onCancel);
    s.addEventListener('pointerleave', this.onLeave);
    s.addEventListener('wheel', this.onWheel, { passive: false });
    s.addEventListener('click', this.onClickCapture, { capture: true });
    s.addEventListener('contextmenu', this.onContextMenu);
    s.addEventListener('scroll', this.onScroll, { passive: true });
    window.addEventListener('pointermove', this.onWindowPointerMove, { capture: true, passive: true });
    this.unsubscribe.push(useUI.subscribe(this.requestNativeSync), useSettings.subscribe(this.requestNativeSync), nativeInk.onAvailable(this.requestNativeSync));
    this.requestNativeSync();
  }

  destroy() {
    this.destroyed = true;
    const s = this.d.scroller;
    s.removeEventListener('pointerdown', this.onDown, { capture: true });
    s.removeEventListener('pointermove', this.onMove);
    s.removeEventListener('pointerup', this.onUp);
    s.removeEventListener('pointercancel', this.onCancel);
    s.removeEventListener('pointerleave', this.onLeave);
    s.removeEventListener('wheel', this.onWheel);
    s.removeEventListener('click', this.onClickCapture, { capture: true });
    s.removeEventListener('contextmenu', this.onContextMenu);
    s.removeEventListener('scroll', this.onScroll);
    window.removeEventListener('pointermove', this.onWindowPointerMove, { capture: true });
    this.unsubscribe.forEach((u) => u());
    nativeInk.disable();
    nativeInk.clearIfShowing();
    for (const h of this.nativeHandoff) nativeInk.shown(h.seq);
    cancelAnimationFrame(this.inertiaRaf);
    cancelAnimationFrame(this.panRaf);
    cancelAnimationFrame(this.renderRaf);
    cancelAnimationFrame(this.nativeSyncRaf);
    this.commitZoom();
    const g = this.gesture;
    if (g?.kind === 'erase') {
      this.flushErase(g);
      docActions.endBatch();
    }
  }

  /** The zoom the page is shown at right now (during a zoom gesture not yet the stored one). */
  private get zoom() {
    return this.preview?.z ?? useUI.getState().zoom;
  }

  toPage(cx: number, cy: number) {
    const r = this.d.page.getBoundingClientRect();
    const z = this.zoom;
    return { x: (cx - r.left) / z, y: (cy - r.top) / z };
  }

  // ------------------------------------------------------------------ native ink layer (Android)

  /** Syncs once the page shows the change (an opened menu, the new zoom). */
  requestNativeSync = () => {
    if (!this.nativeSyncRaf) this.nativeSyncRaf = requestAnimationFrame(this.syncNative);
  };

  /** Tells the native ink layer where and how the pen draws right now. */
  private syncNative = () => {
    cancelAnimationFrame(this.nativeSyncRaf);
    this.nativeSyncRaf = 0;
    if (!nativeInk.available || this.destroyed) return;
    this.lastNativeSync = performance.now();
    const ui = useUI.getState();
    const st = useSettings.getState();
    const can = this.d.canDraw();
    const auto = can && ui.tool === 'hand' && st.penAlwaysDraws;
    const marker = ui.tool === 'highlighter';
    const pen = marker ? ui.highlighters[ui.highlighterIndex] : ui.pens[ui.penIndex];
    const box = (r: DOMRect) => [r.left, r.top, r.right, r.bottom];
    const area = this.d.scroller.getBoundingClientRect();
    const exclude: number[][] = [];
    const skip = (el: Element) => {
      const r = el.getBoundingClientRect();
      if (r.width && r.height && r.right > area.left && r.left < area.right && r.bottom > area.top && r.top < area.bottom) exclude.push(box(r));
    };
    // where onDown leaves the pen to the element
    this.d.scroller.querySelectorAll('[data-own-pointer], button, a[href]').forEach(skip);
    // with "pen always draws" the pen writes into the text box being edited instead
    if (auto) this.d.scroller.querySelectorAll('.ProseMirror-focused').forEach(skip);
    // anything above the page (scroll bar, zoom badge, save state) gets the pointer, not the page
    this.d.scroller.parentElement?.querySelectorAll(':scope > :not(.page-scroller, canvas)').forEach(skip);
    document.querySelectorAll('.toasts > *').forEach(skip);
    nativeInk.configure({
      enabled: can && (ui.tool === 'pen' || marker || auto) && !document.querySelector('.dialog-backdrop, .popover'),
      auto,
      highlighter: marker,
      color: pen.color,
      alpha: marker ? HIGHLIGHTER_OPACITY : 1,
      size: pen.size,
      widthBase: DIRECT_WIDTH.base,
      widthPressure: DIRECT_WIDTH.pressure,
      uniform: marker || !st.pressure,
      zoom: this.zoom,
      dpr: window.devicePixelRatio || 1,
      rect: box(area),
      exclude,
    });
  };

  /** The pen hovers before it touches: a good moment to bring the layer up to date. */
  private onWindowPointerMove = (e: PointerEvent) => {
    if (e.pointerType === 'pen' && !this.gesture && performance.now() - this.lastNativeSync > NATIVE_SYNC_MS) this.syncNative();
  };

  private onScroll = () => {
    // strokes on the native layer would stay where they are
    nativeInk.clearIfShowing();
  };

  // ------------------------------------------------------------------ pointer down

  private onDown = (e: PointerEvent) => {
    this.down(e);
    // the native layer started drawing at once; tell it if this contact is not a stroke after all
    if (e.pointerType === 'pen' && nativeInk.drawsAt(e.clientX, e.clientY)) {
      const g = this.gesture;
      if (!(g?.kind === 'draw' && g.native && g.pointerId === e.pointerId)) nativeInk.reject(e.clientX, e.clientY);
    }
  };

  private down(e: PointerEvent) {
    const isPen = e.pointerType === 'pen';
    const isTouch = e.pointerType === 'touch';
    if (!isTouch) this.commitZoom();
    if (isPen) {
      this.lastPenTime = performance.now();
      this.penDown = true;
      this.stopInertia();
    }
    if (isTouch && (this.penDown || performance.now() - this.lastPenTime < PALM_MS)) {
      // palm rejection
      this.rejectedUntil = performance.now() + 600;
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    const target = e.target as Element;
    if (isOwnPointer(target)) return;
    const st = useSettings.getState();
    let tool: Tool | 'pen-auto' = this.d.canDraw() ? useUI.getState().tool : 'hand';
    // On Android the app passes strokes with the S Pen side button held as the eraser end (buttons 32)
    if (!this.d.canDraw()) {
      // nothing can be drawn
    } else if (isPen && ((e.buttons & 32) !== 0 || e.button === 5 || (st.penButtonErases && (e.buttons & 2) !== 0))) tool = 'eraser';
    else if (isPen && tool === 'hand' && st.penAlwaysDraws && !inFocusedText(target)) tool = 'pen-auto';

    // text boxes: in the one being edited the browser handles everything (caret, selection);
    // mouse and pen click into the others directly
    if (tool === 'hand' || tool === 'text') {
      if (inFocusedText(target)) return;
      if (!isTouch && inText(target)) return;
    }

    if (isTouch && !(INK_TOOLS.has(tool as Tool) && st.drawWithFinger)) {
      this.touchDown(e);
      return;
    }
    if (this.gesture) return; // one pointer at a time
    if (e.pointerType === 'mouse' && (e.button === 1 || (e.button === 0 && tool === 'hand'))) {
      e.preventDefault();
      this.capture(e);
      this.stopInertia();
      this.gesture = { kind: 'mpan', pointerId: e.pointerId, lx: e.clientX, ly: e.clientY, sx: e.clientX, sy: e.clientY };
      return;
    }
    if (e.pointerType === 'mouse' && e.button !== 0) return;

    switch (tool) {
      case 'pen':
      case 'highlighter':
        this.startDraw(e, tool, false);
        return;
      case 'pen-auto':
        this.startDraw(e, 'pen', true);
        return;
      case 'eraser':
        this.startErase(e);
        return;
      case 'text':
        if (isPen) {
          // the pen taps like a mouse click, and scrolls when it moves
          this.touchDown(e);
          return;
        }
        e.preventDefault();
        this.capture(e);
        this.gesture = { kind: 'tap', pointerId: e.pointerId, sx: e.clientX, sy: e.clientY };
        return;
      case 'hand':
        // pen without "always draws": scroll like with a finger
        if (isPen) this.touchDown(e);
        return;
    }
  }

  /**
   * A tap (finger, pen, or a click) that did not draw: into a text box it places the caret there,
   * on the page it puts a new text box there (text tool) or ends editing.
   */
  private tapAt(cx: number, cy: number) {
    for (const el of document.elementsFromPoint(cx, cy)) {
      const tc = el.closest<HTMLElement>('.text-container');
      if (tc?.dataset.el) {
        const ed = editorsById.get(tc.dataset.el);
        if (ed) {
          const pos = ed.view.posAtCoords({ left: cx, top: cy });
          ed.chain().focus().setTextSelection(pos?.pos ?? ed.state.doc.content.size).run();
          return;
        }
      }
      if (el === this.d.page) break;
    }
    if (useUI.getState().tool === 'text' && this.d.canDraw()) {
      const p = this.toPage(cx, cy);
      this.d.createTextAt(p.x, p.y);
    } else blurEditor();
  }

  private capture(e: PointerEvent) {
    try {
      this.d.scroller.setPointerCapture(e.pointerId);
    } catch {
      // pointer already gone
    }
  }

  private pressureOf(e: PointerEvent): number {
    if (e.pointerType !== 'pen') return 0.5;
    return e.pressure > 0 ? Math.round(e.pressure * 100) / 100 : 0.5;
  }

  private startDraw(e: PointerEvent, tool: 'pen' | 'highlighter', tapIsNoStroke: boolean) {
    e.preventDefault();
    e.stopPropagation();
    this.capture(e);
    const ui = useUI.getState();
    const st = useSettings.getState();
    const preset = tool === 'pen' ? ui.pens[ui.penIndex] : ui.highlighters[ui.highlighterIndex];
    const p = this.toPage(e.clientX, e.clientY);
    const native = e.pointerType === 'pen' && nativeInk.drawsAt(e.clientX, e.clientY);
    if (native) nativeInk.started();
    this.gesture = {
      kind: 'draw',
      pointerId: e.pointerId,
      tool,
      color: preset.color,
      size: preset.size,
      sim: !(e.pointerType === 'pen' && st.pressure),
      pts: [p.x, p.y, this.pressureOf(e)],
      predicted: [],
      tapIsNoStroke,
      native,
      sx: e.clientX,
      sy: e.clientY,
      t0: e.timeStamp,
      moved: 0,
    };
    this.scheduleRender();
  }

  private startErase(e: PointerEvent) {
    e.preventDefault();
    e.stopPropagation();
    this.capture(e);
    const ui = useUI.getState();
    const p = this.toPage(e.clientX, e.clientY);
    docActions.beginBatch();
    const live = new Map<ID, InkElement>();
    for (const el of Object.values(useDoc.getState().elements)) if (el.type === 'ink') live.set(el.id, el);
    this.gesture = { kind: 'erase', pointerId: e.pointerId, x: p.x, y: p.y, r: ui.eraserSize / 2 / this.zoom, mode: ui.eraserMode, live, pending: {} };
    this.eraseAt(p.x, p.y, p.x, p.y);
    this.scheduleRender();
  }

  /** Puts what the eraser removed into the document (once per frame, and when the pen lifts). */
  private flushErase(g: EraseGesture) {
    const snap = g.pending;
    g.pending = {};
    if (Object.keys(snap).length) docActions.replace(snap);
  }

  private eraseAt(x0: number, y0: number, x1: number, y1: number) {
    const g = this.gesture;
    if (!g || g.kind !== 'erase') return;
    const dist = Math.hypot(x1 - x0, y1 - y0);
    const steps = Math.max(1, Math.ceil(dist / (g.r / 2)));
    const drop = (id: ID) => {
      g.live.delete(id);
      // a piece cut off earlier in this gesture that never reached the document simply goes away
      if (g.pending[id]) delete g.pending[id];
      else g.pending[id] = null;
    };
    for (let i = 1; i <= steps; i++) {
      const x = x0 + ((x1 - x0) * i) / steps;
      const y = y0 + ((y1 - y0) * i) / steps;
      for (const s of [...g.live.values()]) {
        if (g.mode === 'stroke') {
          if (strokeHit(s, x, y, g.r)) drop(s.id);
        } else {
          const pieces = eraseFromStroke(s, x, y, g.r);
          if (!pieces) continue;
          drop(s.id);
          for (const piece of pieces) {
            g.live.set(piece.id, piece);
            g.pending[piece.id] = piece;
          }
        }
      }
    }
  }

  // ------------------------------------------------------------------ move / up

  private onMove = (e: PointerEvent) => {
    if (e.pointerType === 'pen') {
      this.lastPenTime = performance.now();
      if (!this.gesture && useUI.getState().tool === 'eraser') {
        this.hover = this.toPage(e.clientX, e.clientY);
        this.scheduleRender();
      }
    }
    if (this.touches.has(e.pointerId)) {
      this.touchMove(e);
      return;
    }
    const g = this.gesture;
    if (!g || g.pointerId !== e.pointerId) return;
    switch (g.kind) {
      case 'draw': {
        const list = e.getCoalescedEvents?.() ?? [];
        const events = list.length ? list : [e];
        const minDist = 0.35 / this.zoom;
        for (const ev of events) {
          const p = this.toPage(ev.clientX, ev.clientY);
          const n = g.pts.length;
          if (Math.hypot(p.x - g.pts[n - 3], p.y - g.pts[n - 2]) < minDist) continue;
          g.pts.push(p.x, p.y, this.pressureOf(ev));
        }
        g.moved = Math.max(g.moved, Math.hypot(e.clientX - g.sx, e.clientY - g.sy));
        if (g.native) return; // the points are only a fallback
        g.predicted = this.prediction(e, events[events.length - 1], g);
        this.scheduleRender();
        return;
      }
      case 'erase': {
        const p = this.toPage(e.clientX, e.clientY);
        this.eraseAt(g.x, g.y, p.x, p.y);
        g.x = p.x;
        g.y = p.y;
        this.scheduleRender();
        return;
      }
      case 'mpan': {
        this.d.scroller.scrollLeft -= e.clientX - g.lx;
        this.d.scroller.scrollTop -= e.clientY - g.ly;
        g.lx = e.clientX;
        g.ly = e.clientY;
        return;
      }
    }
  };

  /**
   * Predicted continuation of the live stroke (hides input latency). Not on Android: the pen draws
   * on the fast native layer there, and a predicted tip visibly moves while writing.
   */
  private prediction(e: PointerEvent, last: PointerEvent, g: DrawGesture): number[] {
    const list = platform.kind === 'android' ? [] : (e.getPredictedEvents?.() ?? []);
    const out: number[] = [];
    const n = g.pts.length;
    if (!list.length || n < 6) return out;
    // direction of the last few page units of the stroke
    const lx = g.pts[n - 3];
    const ly = g.pts[n - 2];
    let i = n - 6;
    while (i > 0 && Math.hypot(lx - g.pts[i], ly - g.pts[i + 1]) < 3 / this.zoom) i -= 3;
    const dx = lx - g.pts[i];
    const dy = ly - g.pts[i + 1];
    const dl = Math.hypot(dx, dy);
    for (const ev of list) {
      if (ev.timeStamp - last.timeStamp > PREDICT_MS || out.length >= PREDICT_MAX * 3) break;
      const p = this.toPage(ev.clientX, ev.clientY);
      const px = p.x - lx;
      const py = p.y - ly;
      const pl = Math.hypot(px, py);
      // turning by more than ~45°: the prediction is unreliable
      if (pl && (px * dx + py * dy) / (pl * dl) < 0.7) break;
      out.push(p.x, p.y, g.pts[n - 1]);
    }
    return out;
  }

  private onUp = (e: PointerEvent) => {
    if (e.pointerType === 'pen') {
      this.penDown = false;
      this.lastPenTime = performance.now();
    }
    if (this.touches.has(e.pointerId)) {
      this.touchUp(e);
      return;
    }
    const g = this.gesture;
    if (!g || g.pointerId !== e.pointerId) return;
    this.gesture = null;
    switch (g.kind) {
      case 'draw':
        this.finishDraw(g, e);
        break;
      case 'erase':
        this.flushErase(g);
        docActions.endBatch();
        break;
      case 'mpan':
        if (Math.hypot(e.clientX - g.sx, e.clientY - g.sy) < 4) this.tapAt(e.clientX, e.clientY);
        break;
      case 'tap':
        if (Math.hypot(e.clientX - g.sx, e.clientY - g.sy) < TAP_SLOP) this.tapAt(e.clientX, e.clientY);
        break;
    }
    this.scheduleRender();
  };

  private finishDraw(g: DrawGesture, e: PointerEvent) {
    // use event positions/timestamps: when the main thread is busy, moves arrive late or coalesced
    const moved = Math.max(g.moved, Math.hypot(e.clientX - g.sx, e.clientY - g.sy));
    let extent = 0;
    for (let i = 3; i < g.pts.length; i += 3) extent = Math.max(extent, Math.hypot(g.pts[i] - g.pts[0], g.pts[i + 1] - g.pts[1]) * this.zoom);
    if (g.tapIsNoStroke && moved < 6 && extent < 6 && e.timeStamp - g.t0 < 450) {
      if (g.native) nativeInk.reject(g.sx, g.sy);
      this.clearCanvas();
      this.tapAt(g.sx, g.sy);
      return;
    }
    if (g.native) {
      void this.finishNativeDraw(g, e);
      return;
    }
    this.addStroke(g, this.withEnd(g, e));
  }

  /** The stroke from the points the native layer drew (the page's own points if they do not come). */
  private async finishNativeDraw(g: DrawGesture, e: PointerEvent) {
    const key = this.d.docKey();
    // the page does not move while the pen is down, nor in the moment until the points arrive
    const r = this.d.page.getBoundingClientRect();
    const z = this.zoom;
    const own = this.withEnd(g, e);
    const stroke = await nativeInk.take(g.sx, g.sy);
    if (this.d.docKey() !== key) {
      if (stroke) nativeInk.shown(stroke.seq);
      return;
    }
    if (!stroke) {
      this.addStroke(g, own);
      return;
    }
    const pts: number[] = [];
    for (let i = 0; i < stroke.pts.length; i += 3) pts.push((stroke.pts[i] - r.left) / z, (stroke.pts[i + 1] - r.top) / z, stroke.pts[i + 2]);
    const el = this.addStroke(g, pts, false);
    if (this.destroyed) {
      nativeInk.shown(stroke.seq);
      return;
    }
    this.nativeHandoff.push({ id: el.id, seq: stroke.seq, t0: performance.now(), marker: g.tool === 'highlighter', frames: 0 });
    this.scheduleRender();
  }

  /** The points of the stroke up to where the pen lifted. */
  private withEnd(g: DrawGesture, e: PointerEvent): number[] {
    const end = this.toPage(e.clientX, e.clientY);
    const n = g.pts.length;
    if (Math.hypot(end.x - g.pts[n - 3], end.y - g.pts[n - 2]) * this.zoom > 1) return g.pts.concat(end.x, end.y, g.pts[n - 1]);
    return g.pts;
  }

  private addStroke(g: DrawGesture, raw: number[], handOff = true): InkElement {
    const direct = g.tool === 'pen';
    // a stroke that leaves the page area runs along its edge instead;
    // a direct stroke is not smoothed, so it keeps finer positions
    const scale = direct ? 100 : 10;
    const round = (v: number) => Math.round(Math.max(0, v) * scale) / scale;
    const pts: number[] = [];
    for (let i = 0; i < raw.length; i += 3) pts.push(round(raw[i]), round(raw[i + 1]), raw[i + 2]);
    if (pts.length === 3) pts.push(pts[0] + 0.1, pts[1] + 0.1, pts[2]);
    const ts = now();
    const el: InkElement = { id: newId(), type: 'ink', tool: g.tool, color: g.color, size: g.size, pts, z: ts, updatedAt: ts };
    if (g.sim) el.sim = true;
    if (direct) el.direct = true;
    docActions.add([el]);
    if (handOff) this.handOff(el);
    return el;
  }

  /** Keeps a finished stroke on the canvas, in its final shape, until the SVG layer shows it. */
  private handOff(el: InkElement) {
    this.handoff.push({ el, t0: performance.now() });
    this.scheduleRender();
  }

  private onCancel = (e: PointerEvent) => {
    if (e.pointerType === 'pen') this.penDown = false;
    if (this.touches.has(e.pointerId)) {
      this.touches.delete(e.pointerId);
      if (this.touchMode === 'pinch' && this.touches.size < 2) {
        this.endPinch();
        this.touchMode = this.touches.size ? 'pan' : 'idle';
        const rest = [...this.touches.values()][0];
        if (rest) this.lastPan = { x: rest.x, y: rest.y, t: performance.now() };
      }
      if (this.touches.size === 0) this.touchMode = 'idle';
      return;
    }
    const g = this.gesture;
    if (!g || g.pointerId !== e.pointerId) return;
    this.gesture = null;
    if (g.kind === 'erase') {
      this.flushErase(g);
      docActions.endBatch();
    }
    if (g.kind === 'draw' && g.pts.length > 6) this.finishDraw({ ...g, tapIsNoStroke: false }, e);
    else if (g.kind === 'draw' && g.native) nativeInk.reject(g.sx, g.sy);
    this.scheduleRender();
  };

  private onLeave = (e: PointerEvent) => {
    if (e.pointerType === 'pen' && this.hover) {
      this.hover = null;
      this.scheduleRender();
    }
  };

  // ------------------------------------------------------------------ touch: pan / pinch

  private touchDown(e: PointerEvent) {
    this.stopInertia();
    e.preventDefault();
    this.capture(e);
    this.touches.set(e.pointerId, { x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, t0: performance.now() });
    if (this.touches.size === 1) {
      this.touchMode = 'pan';
      this.wasPinch = false;
      this.lastPan = { x: e.clientX, y: e.clientY, t: performance.now() };
      this.panSamples = [];
    } else if (this.touches.size === 2) {
      const [a, b] = [...this.touches.values()];
      const p = this.toPage((a.x + b.x) / 2, (a.y + b.y) / 2);
      this.pinch0 = { dist: Math.max(10, Math.hypot(a.x - b.x, a.y - b.y)), zoom: this.zoom, px: p.x, py: p.y };
      this.touchMode = 'pinch';
      this.wasPinch = true;
    }
  }

  private endPinch() {
    this.pinch0 = null;
    this.commitZoom();
  }

  private touchMove(e: PointerEvent) {
    const t = this.touches.get(e.pointerId)!;
    t.x = e.clientX;
    t.y = e.clientY;
    if (this.touchMode === 'pan') {
      const dx = t.x - this.lastPan.x;
      const dy = t.y - this.lastPan.y;
      this.panBy(dx, dy);
      this.lastPan = { x: t.x, y: t.y, t: performance.now() };
      const samples = this.panSamples;
      samples.push({ t: e.timeStamp, x: t.x, y: t.y });
      while (samples.length > 2 && e.timeStamp - samples[0].t > PAN_SPEED_WINDOW_MS) samples.shift();
    } else if (this.touchMode === 'pinch' && this.pinch0 && this.touches.size >= 2) {
      const [a, b] = [...this.touches.values()];
      const dist = Math.max(10, Math.hypot(a.x - b.x, a.y - b.y));
      this.previewZoom(this.pinch0.zoom * (dist / this.pinch0.dist), (a.x + b.x) / 2, (a.y + b.y) / 2, this.pinch0.px, this.pinch0.py);
    }
  }

  private touchUp(e: PointerEvent) {
    const t = this.touches.get(e.pointerId);
    this.touches.delete(e.pointerId);
    if (t && this.touchMode === 'pan' && this.touches.size === 0 && !this.wasPinch && Math.hypot(t.x - t.sx, t.y - t.sy) < TAP_SLOP && performance.now() - t.t0 < TAP_MS) {
      this.touchMode = 'idle';
      this.flushPan();
      this.tapAt(e.clientX, e.clientY);
      return;
    }
    if (this.touchMode === 'pinch') {
      if (this.touches.size < 2) this.endPinch();
      if (this.touches.size === 1) {
        const rest = [...this.touches.values()][0];
        this.touchMode = 'pan';
        this.lastPan = { x: rest.x, y: rest.y, t: performance.now() };
        this.panSamples = [];
      } else if (this.touches.size === 0) this.touchMode = 'idle';
      return;
    }
    if (this.touchMode === 'pan' && this.touches.size === 0) {
      this.touchMode = 'idle';
      if (performance.now() - this.lastPan.t < 80) this.startInertia(this.panVelocity(e.timeStamp));
      return;
    }
    if (this.touches.size === 0) this.touchMode = 'idle';
  }

  /**
   * Scrolls with the finger. Touch events can come more often than frames (or two in one frame):
   * collecting them and scrolling once per frame keeps the motion even and saves layout work.
   */
  private panBy(dx: number, dy: number) {
    this.panDelta.x += dx;
    this.panDelta.y += dy;
    if (!this.panRaf) this.panRaf = requestAnimationFrame(this.flushPan);
  }

  private flushPan = () => {
    cancelAnimationFrame(this.panRaf);
    this.panRaf = 0;
    const { x, y } = this.panDelta;
    this.panDelta = { x: 0, y: 0 };
    if (x) this.d.scroller.scrollLeft -= x;
    if (y) this.d.scroller.scrollTop -= y;
  };

  /** Finger speed (px/ms) over the last moments of the pan, from the distance over a time window. */
  private panVelocity(upTime: number): { x: number; y: number } {
    const s = this.panSamples;
    this.panSamples = [];
    if (s.length < 2) return { x: 0, y: 0 };
    const a = s[0];
    const b = s[s.length - 1];
    // the finger rested before it lifted
    if (upTime - b.t > 60) return { x: 0, y: 0 };
    const dt = b.t - a.t;
    if (dt < 8) return { x: 0, y: 0 };
    return { x: (b.x - a.x) / dt, y: (b.y - a.y) / dt };
  }

  private startInertia(v: { x: number; y: number }) {
    this.flushPan();
    let last = performance.now();
    let { x: vx, y: vy } = v;
    const step = (ts: number) => {
      const dt = Math.min(40, ts - last);
      last = ts;
      this.d.scroller.scrollLeft -= vx * dt;
      this.d.scroller.scrollTop -= vy * dt;
      const decay = Math.pow(0.94, dt / 16);
      vx *= decay;
      vy *= decay;
      if (Math.abs(vx) + Math.abs(vy) > 0.02) this.inertiaRaf = requestAnimationFrame(step);
    };
    this.inertiaRaf = requestAnimationFrame(step);
  }

  private stopInertia() {
    cancelAnimationFrame(this.inertiaRaf);
    this.flushPan();
  }

  /** Sets the zoom so that page point (px, py) stays under client point (cx, cy). */
  zoomAt(z: number, cx: number, cy: number, px: number, py: number) {
    this.preview = null;
    flushSync(() => useUI.getState().setZoom(z));
    const zr = useUI.getState().zoom;
    const pr = this.d.page.getBoundingClientRect();
    this.d.scroller.scrollLeft += pr.left + px * zr - cx;
    this.d.scroller.scrollTop += pr.top + py * zr - cy;
  }

  /** Zoom around the middle of the view (buttons, keyboard). */
  zoomCentered(z: number) {
    const r = this.d.scroller.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    const p = this.toPage(cx, cy);
    this.zoomAt(clampZoom(z), cx, cy, p.x, p.y);
  }

  /**
   * Shows the page at zoom z with page point (px, py) under client point (cx, cy), without rendering
   * it again: the sizer is scaled and moved to where zoom and scroll position will put the page.
   */
  private previewZoom(z: number, cx: number, cy: number, px: number, py: number) {
    z = clampZoom(z);
    const s = this.d.scroller;
    const sizer = this.d.page.parentElement;
    if (!sizer) return;
    const z0 = useUI.getState().zoom;
    const left0 = this.d.page.offsetLeft;
    // the size of the content in page units
    const contentW = (parseFloat(sizer.style.width) - left0) / z0;
    const contentH = parseFloat(sizer.style.height) / z0;
    // the pages sit in the middle while they are narrower than the view (see Viewer)
    const left = Math.max(0, Math.floor((s.offsetWidth - contentW * z) / 2));
    const sr = s.getBoundingClientRect();
    const vx = cx - sr.left - s.clientLeft;
    const vy = cy - sr.top - s.clientTop;
    // the scroll position the page will have at zoom z, limited like the real one
    const maxX = Math.max(0, Math.max(left + contentW * z, s.clientWidth) - s.clientWidth);
    const maxY = Math.max(0, Math.max(contentH * z, s.clientHeight) - s.clientHeight);
    const sx = Math.min(maxX, Math.max(0, left + px * z - vx));
    const sy = Math.min(maxY, Math.max(0, py * z - vy));
    const k = z / z0;
    const tx = s.scrollLeft - sx + left - k * left0;
    const ty = s.scrollTop - sy;
    sizer.style.transformOrigin = '0 0';
    sizer.style.transform = `translate(${tx}px, ${ty}px) scale(${k})`;
    this.preview = { z, cx, cy, px, py };
    // strokes on the native layer would stay where they are
    nativeInk.clearIfShowing();
  }

  /** Ends a zoom preview: sets the zoom and the scroll position in the same frame. */
  private commitZoom() {
    if (this.wheelTimer) clearTimeout(this.wheelTimer);
    this.wheelTimer = null;
    const p = this.preview;
    if (!p) return;
    const sizer = this.d.page.parentElement;
    if (sizer) sizer.style.transform = '';
    this.zoomAt(p.z, p.cx, p.cy, p.px, p.py);
  }

  private onWheel = (e: WheelEvent) => {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    const p = this.toPage(e.clientX, e.clientY);
    const factor = Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0025));
    this.previewZoom(this.zoom * factor, e.clientX, e.clientY, p.x, p.y);
    if (this.wheelTimer) clearTimeout(this.wheelTimer);
    this.wheelTimer = setTimeout(() => this.commitZoom(), WHEEL_ZOOM_COMMIT_MS);
  };

  private onClickCapture = (e: MouseEvent) => {
    const pe = e as PointerEvent;
    if (pe.pointerType === 'touch' && performance.now() < this.rejectedUntil) {
      e.preventDefault();
      e.stopPropagation();
    }
  };

  private onContextMenu = (e: MouseEvent) => {
    if (!isOwnPointer(e.target as Element)) e.preventDefault();
  };

  // ------------------------------------------------------------------ live rendering

  private scheduleRender() {
    if (!this.renderRaf) this.renderRaf = requestAnimationFrame(this.render);
  }

  private clearCanvas() {
    const c = this.d.canvas;
    this.ctx.setTransform(1, 0, 0, 1, 0, 0);
    this.ctx.clearRect(0, 0, c.width, c.height);
  }

  private render = () => {
    this.renderRaf = 0;
    const c = this.d.canvas;
    const dpr = window.devicePixelRatio || 1;
    const w = Math.round(c.clientWidth * dpr);
    const h = Math.round(c.clientHeight * dpr);
    if (c.width !== w || c.height !== h) {
      c.width = w;
      c.height = h;
    }
    const ctx = this.ctx;
    this.clearCanvas();
    const g = this.gesture;
    this.nativePendingHandoff();
    const finished = this.pendingHandoff();
    const showHover = !g && this.hover && useUI.getState().tool === 'eraser';
    if (!g && !showHover && !finished.length) return;
    const pr = this.d.page.getBoundingClientRect();
    const cr = c.getBoundingClientRect();
    const z = this.zoom;
    ctx.setTransform(dpr * z, 0, 0, dpr * z, dpr * (pr.left - cr.left), dpr * (pr.top - cr.top));
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    if (finished.length) {
      for (const el of finished) this.drawFinished(el);
      this.scheduleRender(); // until the SVG layer shows them
    }
    if (showHover && this.hover) {
      this.drawEraserCursor(this.hover.x, this.hover.y, useUI.getState().eraserSize / 2 / z);
      return;
    }
    if (!g) return;
    if (g.kind === 'draw' && !g.native) {
      const pts = g.predicted.length ? g.pts.concat(g.predicted) : g.pts;
      if (g.tool === 'highlighter') {
        ctx.globalAlpha = HIGHLIGHTER_OPACITY;
        ctx.strokeStyle = g.color;
        ctx.lineWidth = g.size;
        ctx.stroke(new Path2D(polylinePath(pts)));
        ctx.globalAlpha = 1;
      } else {
        ctx.fillStyle = g.color;
        ctx.fill(new Path2D(directPath(directShapes(pts, g.size, g.sim))));
      }
    } else if (g.kind === 'erase') {
      this.flushErase(g);
      this.drawEraserCursor(g.x, g.y, g.r);
    }
  };

  /** Finished strokes still waiting for their SVG version; drops the ones that are in the page (or gone). */
  private pendingHandoff(): InkElement[] {
    if (!this.handoff.length) return [];
    const t = performance.now();
    const { elements } = useDoc.getState();
    this.handoff = this.handoff.filter((h) => {
      if (!elements[h.el.id] || t - h.t0 > HANDOFF_MAX_MS) return false; // undone, another file or never shown
      // once the path is in the page, canvas and SVG change in the same frame
      return !this.d.page.querySelector(`.ink-layer [data-id="${h.el.id}"]`);
    });
    return this.handoff.map((h) => h.el);
  }

  /** Tells the native layer which of its strokes the page shows now (it then clears them). */
  private nativePendingHandoff() {
    if (!this.nativeHandoff.length) return;
    const t = performance.now();
    const { elements } = useDoc.getState();
    this.nativeHandoff = this.nativeHandoff.filter((h) => {
      if (this.d.page.querySelector(`.ink-layer [data-id="${h.id}"]`)) h.frames++;
      const done = !elements[h.id] || t - h.t0 > HANDOFF_MAX_MS || h.frames > (h.marker ? MARKER_HANDOFF_FRAMES : 0);
      if (done) nativeInk.shown(h.seq);
      return !done;
    });
    if (this.nativeHandoff.length) this.scheduleRender();
  }

  /** Draws a stroke exactly like the SVG layer (InkLayer) does. */
  private drawFinished(el: InkElement) {
    const ctx = this.ctx;
    const geo = inkGeometry(el);
    if (geo.mode === 'fill') {
      ctx.fillStyle = el.color;
      ctx.fill(new Path2D(geo.d));
      return;
    }
    ctx.globalAlpha = el.tool === 'highlighter' ? HIGHLIGHTER_OPACITY : 1;
    ctx.strokeStyle = el.color;
    ctx.lineWidth = el.size;
    ctx.stroke(new Path2D(geo.d));
    ctx.globalAlpha = 1;
  }

  private drawEraserCursor(x: number, y: number, r: number) {
    const ctx = this.ctx;
    const z = this.zoom;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255,255,255,0.35)';
    ctx.fill();
    ctx.lineWidth = 1.2 / z;
    ctx.strokeStyle = '#666';
    ctx.stroke();
  }
}
