import { describe, expect, it } from 'vitest';
import { degrees, PDFArray, PDFDict, PDFDocument, PDFName, PDFString } from '@cantoo/pdf-lib';
import type { InkElement, PageElement, TextElement } from '../src/model/types';
import { readAnnotatedPdf, writeAnnotatedPdf } from '../src/pdf/annotate';
import { applyMatrix, displayToUser, invertMatrix, pdfLayout } from '../src/pdf/layout';

async function samplePdf(opts: { rotate?: number; encrypt?: 'AES-128' | 'AES-256'; foreignAnnot?: boolean; nextNoteText?: boolean } = {}) {
  const doc = await PDFDocument.create();
  const p1 = doc.addPage([595.28, 841.89]);
  p1.drawText('Seite 1', { x: 50, y: 790 });
  const p2 = doc.addPage([595.28, 841.89]);
  p2.drawText('Seite 2', { x: 50, y: 790 });
  if (opts.rotate) p2.setRotation(degrees(opts.rotate));
  const annots = [];
  if (opts.foreignAnnot) {
    annots.push(doc.context.register(doc.context.obj({ Type: 'Annot', Subtype: 'Text', Rect: [10, 10, 30, 30], Contents: PDFString.of('Notiz aus Acrobat') })));
  }
  if (opts.nextNoteText) {
    // a text box as NextNote writes it (page-local coordinates)
    const doc0 = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Hallo' }] }] };
    const data = { v: 1, el: { id: 'txt1', type: 'text', x: 60, y: 200, w: null, z: 4, updatedAt: 1003, doc: doc0 } };
    annots.push(
      doc.context.register(
        doc.context.obj({
          Type: 'Annot',
          Subtype: 'FreeText',
          Rect: [40, 600, 200, 640],
          NM: PDFString.of('nextnote:txt1'),
          Contents: PDFString.of('Hallo'),
          NextNote: doc.context.register(doc.context.flateStream(JSON.stringify(data))),
        }),
      ),
    );
  }
  if (annots.length) p1.node.set(PDFName.of('Annots'), doc.context.obj(annots));
  if (opts.encrypt) doc.encrypt({ userPassword: '', ownerPassword: 'geheim', permissions: { modifying: false }, algorithm: opts.encrypt });
  return doc.save();
}

function elementsOn(pages: { w: number; h: number }[]): InkElement[] {
  const slots = pdfLayout(pages).slots;
  const s1 = slots[0];
  const s2 = slots[1];
  const pen: InkElement = {
    id: 'pen1',
    type: 'ink',
    tool: 'pen',
    color: '#1976D2',
    size: 2.5,
    pts: [s1.x + 100, s1.y + 100, 0.4, s1.x + 140, s1.y + 120, 0.7, s1.x + 180, s1.y + 110, 0.5],
    direct: true,
    sim: true,
    z: 1,
    updatedAt: 1000,
  };
  const marker: InkElement = { id: 'hl1', type: 'ink', tool: 'highlighter', color: '#FFF200', size: 16, pts: [s2.x + 50, s2.y + 60, 0.5, s2.x + 250, s2.y + 60, 0.5], z: 2, updatedAt: 1001 };
  // shapes come from NextNote: NextPDF shows and keeps them
  const ellipse: InkElement = { id: 'sh1', type: 'ink', tool: 'pen', color: '#D32F2F', size: 2, pts: [s2.x + 300, s2.y + 300, 0.5, s2.x + 400, s2.y + 360, 0.5], shape: 'ellipse', sim: true, z: 3, updatedAt: 1002 };
  return [pen, marker, ellipse];
}

const byId = (els: PageElement[]) => Object.fromEntries(els.map((e) => [e.id, e]));

async function annotationsOf(bytes: Uint8Array) {
  const doc = await PDFDocument.load(bytes);
  return doc.getPages().map((p) => {
    const arr = p.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
    if (!arr) return [];
    return arr.asArray().map((ref) => {
      const d = doc.context.lookup(ref, PDFDict);
      return String(d.get(PDFName.of('Subtype')));
    });
  });
}

describe('PDF annotations', () => {
  it('writes strokes as standard Ink annotations and reads them back unchanged', async () => {
    const original = await samplePdf();
    const first = await readAnnotatedPdf(original);
    expect(first.clean).toBeNull();
    expect(first.elements).toEqual([]);
    expect(first.pages).toHaveLength(2);
    expect(first.pages[0].w).toBeCloseTo(793.71, 1);

    const els = elementsOn(first.pages);
    const out = await writeAnnotatedPdf(original, first.pages, { elements: byId(els), tombstones: { gone: 5 }, baseId: 'b1' });
    expect(await annotationsOf(out)).toEqual([['/Ink'], ['/Ink', '/Ink']]);

    const back = await readAnnotatedPdf(out);
    expect(byId(back.elements)).toEqual(byId(els));
    expect(back.tombstones).toEqual({ gone: 5 });
    expect(back.baseId).toBe('b1');
    // the clean copy has none of our annotations left
    expect(back.clean).not.toBeNull();
    expect(await annotationsOf(back.clean!)).toEqual([[], []]);
  });

  it('does not grow when saved again and again', async () => {
    const original = await samplePdf();
    const { pages } = await readAnnotatedPdf(original);
    const body = { elements: byId(elementsOn(pages)), tombstones: {} };
    let bytes = await writeAnnotatedPdf(original, pages, body);
    const size1 = bytes.length;
    for (let i = 0; i < 3; i++) {
      const r = await readAnnotatedPdf(bytes);
      bytes = await writeAnnotatedPdf(r.clean ?? bytes, r.pages, body);
    }
    expect(Math.abs(bytes.length - size1)).toBeLessThan(size1 * 0.05);
    expect(await annotationsOf(bytes)).toEqual([['/Ink'], ['/Ink', '/Ink']]);
  });

  it('keeps annotations of other apps', async () => {
    const original = await samplePdf({ foreignAnnot: true });
    const { pages } = await readAnnotatedPdf(original);
    const out = await writeAnnotatedPdf(original, pages, { elements: byId(elementsOn(pages).slice(0, 1)), tombstones: {} });
    expect(await annotationsOf(out)).toEqual([['/Text', '/Ink'], []]);
    const back = await readAnnotatedPdf(out);
    expect(back.elements.map((e) => e.id)).toEqual(['pen1']);
    expect(await annotationsOf(back.clean!)).toEqual([['/Text'], []]);
  });

  it("reads NextNote's text boxes and writes them back", async () => {
    const original = await samplePdf({ nextNoteText: true });
    const first = await readAnnotatedPdf(original);
    const slot = pdfLayout(first.pages).slots[0];
    expect(first.elements).toHaveLength(1);
    const txt = first.elements[0] as TextElement;
    expect(txt).toMatchObject({ id: 'txt1', type: 'text', x: slot.x + 60, y: slot.y + 200, w: null });
    expect(await annotationsOf(first.clean!)).toEqual([[], []]);
    const all = [txt, ...elementsOn(first.pages).slice(0, 1)];
    const out = await writeAnnotatedPdf(first.clean!, first.pages, { elements: byId(all), tombstones: {} });
    expect(await annotationsOf(out)).toEqual([['/FreeText', '/Ink'], []]);
    const back = await readAnnotatedPdf(out);
    expect(byId(back.elements)).toEqual(byId(all));
  });

  it('writes formatted text boxes with an appearance other PDF viewers show', async () => {
    const original = await samplePdf();
    const { pages } = await readAnnotatedPdf(original);
    const slot = pdfLayout(pages).slots[1];
    const text: TextElement = {
      id: 'tb1',
      type: 'text',
      x: slot.x + 80,
      y: slot.y + 120,
      w: 240,
      z: 5,
      updatedAt: 2000,
      doc: {
        type: 'doc',
        content: [
          { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Überschrift' }] },
          {
            type: 'paragraph',
            content: [
              { type: 'text', text: 'fett ', marks: [{ type: 'bold' }] },
              { type: 'text', text: 'rot', marks: [{ type: 'textStyle', attrs: { color: '#C00000', fontSize: '14pt' } }] },
            ],
          },
          { type: 'bulletList', content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Punkt α' }] }] }] },
        ],
      },
    };
    const out = await writeAnnotatedPdf(original, pages, { elements: { tb1: text }, tombstones: {} }, { measured: new Map([['tb1', { w: 240, h: 90 }]]) });
    expect(await annotationsOf(out)).toEqual([[], ['/FreeText']]);
    const doc = await PDFDocument.load(out);
    const annot = doc.context.lookup(doc.getPages()[1].node.lookup(PDFName.of('Annots'), PDFArray).get(0), PDFDict);
    expect(annot.lookup(PDFName.of('Contents'))?.toString()).toBeTruthy();
    const back = await readAnnotatedPdf(out);
    expect(back.elements).toEqual([text]);
  });

  it('handles rotated pages', async () => {
    const original = await samplePdf({ rotate: 90 });
    const { pages } = await readAnnotatedPdf(original);
    expect(pages[1].w).toBeCloseTo(1122.52, 1); // landscape on screen
    const els = elementsOn(pages);
    const out = await writeAnnotatedPdf(original, pages, { elements: byId(els), tombstones: {} });
    const back = await readAnnotatedPdf(out);
    expect(byId(back.elements)).toEqual(byId(els));
  });

  it.each(['AES-128', 'AES-256'] as const)('opens files that are protected against changes (%s)', async (algorithm) => {
    const original = await samplePdf({ encrypt: algorithm });
    expect(await PDFDocument.load(original).then(() => 'opened', (e) => String(e))).toMatch(/encrypt/i);
    const { pages } = await readAnnotatedPdf(original);
    const els = elementsOn(pages);
    const out = await writeAnnotatedPdf(original, pages, { elements: byId(els), tombstones: {} });
    // the result is a normal PDF that every app can open
    const plain = await PDFDocument.load(out);
    expect(plain.isEncrypted).toBe(false);
    expect(plain.getPageCount()).toBe(2);
    const back = await readAnnotatedPdf(out);
    expect(byId(back.elements)).toEqual(byId(els));
  });

  it('maps display coordinates to PDF user space for every rotation', () => {
    const box = { x0: 10, y0: 20, x1: 610, y1: 820 };
    for (const rot of [0, 90, 180, 270]) {
      const m = displayToUser(box, rot);
      const swap = rot % 180 !== 0;
      const w = ((swap ? 800 : 600) * 96) / 72;
      const h = ((swap ? 600 : 800) * 96) / 72;
      const corners = [applyMatrix(m, 0, 0), applyMatrix(m, w, 0), applyMatrix(m, 0, h), applyMatrix(m, w, h)].map(([x, y]) => [Math.round(x), Math.round(y)]);
      // the four corners of the visible page end up on the four corners of the box
      expect(corners.map((c) => c.join(',')).sort()).toEqual(['10,20', '10,820', '610,20', '610,820']);
      const back = applyMatrix(invertMatrix(m), ...applyMatrix(m, 123, 456));
      expect(back[0]).toBeCloseTo(123, 6);
      expect(back[1]).toBeCloseTo(456, 6);
    }
    // the top left corner on screen is the top left of an unrotated page
    expect(applyMatrix(displayToUser(box, 0), 0, 0)).toEqual([10, 820]);
  });
});
