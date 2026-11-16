import { useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { CanvasController } from '../ink/controller';
import { editorsById, setLastInputKind } from '../editor/active';
import type { ID, TextElement } from '../model/types';
import { newId, now } from '../model/util';
import { pageIndexAt, pdfLayout, type PdfLayout } from '../pdf/layout';
import { docActions, draftTexts, useDoc } from '../state/doc';
import { saveNow, useSession } from '../state/session';
import { useUI } from '../state/ui';
import { InkLayer } from './InkLayer';
import { PdfPages } from './PdfPages';
import { PdfScrollbar } from './PdfScrollbar';
import { TextBox } from './TextBox';
import { loadPdfPosition, savePdfPosition } from './pdfPosition';

/** Used by the toolbar: zoom keeping the middle of the view in place. */
export const viewerApi = {
  zoomTo: (_z: number) => {},
  fitWidth: () => {},
  /** A new text box in the middle of the view (the text bar used without one). */
  createTextInView: (): ID | null => null,
};

/**
 * Puts a new, empty text box at page point (x, y) (the caret where the pointer was) and focuses it.
 * Null if the point is not on a page.
 */
function createTextAt(layout: PdfLayout | null, x: number, y: number): ID | null {
  const slot = layout?.slots.find((s) => x >= s.x - 4 && x <= s.x + s.w + 4 && y >= s.y - 4 && y <= s.y + s.h + 4);
  if (!slot || useSession.getState().locked) return null;
  // other boxes nothing was typed into go
  const { elements } = useDoc.getState();
  const empties = [...draftTexts].filter((id) => elements[id]);
  if (empties.length) docActions.remove(empties, false);
  const ts = now();
  const el: TextElement = {
    id: newId(),
    type: 'text',
    x: Math.round(Math.min(Math.max(slot.x, x - 6), slot.x + slot.w - 48)),
    y: Math.round(Math.min(Math.max(slot.y, y - 14), slot.y + slot.h - 24)),
    w: null,
    z: ts,
    updatedAt: ts,
    doc: { type: 'doc', content: [{ type: 'paragraph' }] },
  };
  draftTexts.add(el.id);
  flushSync(() => docActions.add([el], false));
  const ed = editorsById.get(el.id);
  if (ed) ed.commands.focus('end');
  else docActions.requestFocus({ id: el.id });
  setLastInputKind('text');
  return el.id;
}

/** The zoom at which the pages fill the width of the view (rounded down: no horizontal scroll bar). */
const fitZoom = (scroller: HTMLElement, width: number) => Math.floor(((scroller.clientWidth - 2) / width) * 100) / 100;

/** The open PDF: its pages stacked from top to bottom, the strokes above them. */
export function Viewer() {
  const file = useSession((s) => s.file);
  const pages = useSession((s) => s.pages);
  const data = useSession((s) => s.renderBytes);
  const version = useSession((s) => s.version);
  const zoom = useUI((s) => s.zoom);
  const layout = useMemo(() => (pages ? pdfLayout(pages) : null), [pages]);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const pageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const controllerRef = useRef<CanvasController | null>(null);
  const [view, setView] = useState({ w: 800, h: 600 });
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  const key = file?.key ?? null;
  const keyRef = useRef(key);
  keyRef.current = key;

  useEffect(() => {
    const s = scrollerRef.current;
    if (!s) return;
    setScroller(s);
    // the text bar comes and goes above the view: the pages stay where they are on screen
    let top = s.getBoundingClientRect().top;
    // outer size incl. scrollbars, so the value does not change when they appear
    const ro = new ResizeObserver(() => {
      const t = s.getBoundingClientRect().top;
      if (t !== top) s.scrollTop += t - top;
      top = t;
      setView({ w: s.offsetWidth, h: s.offsetHeight });
    });
    ro.observe(s);
    setView({ w: s.offsetWidth, h: s.offsetHeight });
    return () => ro.disconnect();
  }, []);

  // input on the page
  useEffect(() => {
    const scroller = scrollerRef.current;
    const page = pageRef.current;
    const canvas = canvasRef.current;
    if (!scroller || !page || !canvas) return;
    const c = new CanvasController({
      scroller,
      page,
      canvas,
      docKey: () => keyRef.current,
      canDraw: () => !useSession.getState().locked,
      createTextAt: (x, y) => createTextAt(layoutRef.current, x, y),
    });
    controllerRef.current = c;
    viewerApi.zoomTo = (z) => c.zoomCentered(z);
    viewerApi.fitWidth = () => {
      const l = layoutRef.current;
      if (l) c.zoomCentered(fitZoom(scroller, l.width));
    };
    viewerApi.createTextInView = () => {
      const l = layoutRef.current;
      if (!l) return null;
      const r = scroller.getBoundingClientRect();
      const p = c.toPage(r.left + r.width / 2, r.top + r.height / 3);
      const slot = l.slots[pageIndexAt(l.slots, p.y)];
      return createTextAt(l, Math.min(Math.max(p.x, slot.x + 40), slot.x + slot.w - 200), Math.min(Math.max(p.y, slot.y + 40), slot.y + slot.h - 40));
    };
    return () => {
      c.destroy();
      controllerRef.current = null;
      viewerApi.zoomTo = () => {};
      viewerApi.fitWidth = () => {};
      viewerApi.createTextInView = () => null;
    };
  }, []);
  const layoutRef = useRef(layout);
  layoutRef.current = layout;

  // menus open and close, the toolbar wraps: the native ink layer has to know where it may draw
  useEffect(() => {
    controllerRef.current?.requestNativeSync();
  });

  // keyboard
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t?.closest?.('input, textarea, select') || t?.isContentEditable || document.querySelector('.dialog-backdrop')) return;
      const mod = e.ctrlKey || e.metaKey;
      const k = e.key.toLowerCase();
      if (mod && !e.shiftKey && k === 'z') {
        e.preventDefault();
        docActions.undo();
      } else if (mod && (k === 'y' || (e.shiftKey && k === 'z'))) {
        e.preventDefault();
        docActions.redo();
      } else if (mod && k === 's') {
        e.preventDefault();
        void saveNow();
      } else if (mod && (e.key === '+' || e.key === '=')) {
        e.preventDefault();
        viewerApi.zoomTo(useUI.getState().zoom * 1.15);
      } else if (mod && e.key === '-') {
        e.preventDefault();
        viewerApi.zoomTo(useUI.getState().zoom / 1.15);
      } else if (mod && e.key === '0') {
        e.preventDefault();
        viewerApi.fitWidth();
      } else if (!mod && (e.key === 'PageDown' || e.key === 'PageUp' || e.key === ' ')) {
        const s = scrollerRef.current;
        if (!s) return;
        e.preventDefault();
        const dir = e.key === 'PageUp' || (e.key === ' ' && e.shiftKey) ? -1 : 1;
        s.scrollBy({ top: dir * s.clientHeight * 0.9 });
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  // a file opens where it was last viewed on this device; otherwise at the top, as wide as the view
  const restoredRef = useRef<string | null>(null);
  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller || !key || !layout) return;
    const { slots } = layout;
    if (!slots.length) return;
    if (restoredRef.current !== key) {
      restoredRef.current = key;
      const pos = loadPdfPosition(key);
      if (pos) {
        const slot = slots[Math.min(Math.max(0, Math.floor(pos.page)), slots.length - 1)];
        const off = Math.min(1, Math.max(0, pos.off));
        scroller.scrollTo({ left: scroller.scrollLeft, top: (slot.y + off * slot.h) * useUI.getState().zoom });
      } else {
        if (layout.width * useUI.getState().zoom > scroller.clientWidth) useUI.getState().setZoom(fitZoom(scroller, layout.width));
        scroller.scrollTo({ left: 0, top: 0 });
      }
    }
    let timer: ReturnType<typeof setTimeout> | null = null;
    const save = () => {
      timer = null;
      if (keyRef.current !== key) return;
      const top = scroller.scrollTop / useUI.getState().zoom;
      const page = pageIndexAt(slots, top);
      const slot = slots[page];
      savePdfPosition(key, { page, off: Math.min(1, Math.max(0, (top - slot.y) / slot.h)) });
    };
    const onScroll = () => {
      if (timer === null) timer = setTimeout(save, 300);
    };
    scroller.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      scroller.removeEventListener('scroll', onScroll);
      if (timer !== null) {
        clearTimeout(timer);
        save();
      }
    };
  }, [key, layout]);

  const elements = useDoc((s) => s.elements);
  const texts = useMemo(() => Object.values(elements).filter((e): e is TextElement => e.type === 'text').sort((a, b) => a.z - b.z), [elements]);
  const locked = useSession((s) => !!s.locked);
  const width = layout?.width ?? 0;
  const height = layout?.height ?? 0;
  // narrower than the view: in the middle
  const left = Math.max(0, Math.floor((view.w - width * zoom) / 2));

  return (
    <div className="viewer">
      <div className="page-scroller" ref={scrollerRef}>
        <div className="page-sizer" style={{ width: left + width * zoom, height: height * zoom }}>
          <div ref={pageRef} className="page" style={{ left, width, height, transform: `scale(${zoom})` }}>
            {layout && data && <PdfPages data={data} version={version} slots={layout.slots} zoom={zoom} scroller={scroller} />}
            {layout && texts.map((el) => <TextBox key={el.id} el={el} readOnly={locked} />)}
            {layout && <InkLayer width={Math.ceil(width)} height={Math.ceil(height)} />}
          </div>
        </div>
      </div>
      <canvas ref={canvasRef} className="live-ink" />
      {layout && <PdfScrollbar scroller={scroller} slots={layout.slots} zoom={zoom} />}
    </div>
  );
}
