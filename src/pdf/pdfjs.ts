/** pdf.js, loaded on first use (it is large). */
export async function loadPdfjs() {
  const pdfjs = await import('pdfjs-dist');
  const worker = await import('pdfjs-dist/build/pdf.worker.min.mjs?url');
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
  return pdfjs;
}

/** Opens a PDF with pdf.js (the data is copied: pdf.js hands it over to its worker). */
export async function openPdfjs(data: ArrayBuffer | Uint8Array) {
  const pdfjs = await loadPdfjs();
  return pdfjs.getDocument({ data: new Uint8Array(data).slice() }).promise;
}

/** Page sizes in CSS pixels at 100 % (for PDFs that pdf-lib cannot open). */
export async function pdfjsPageBoxes(data: Uint8Array): Promise<{ w: number; h: number }[]> {
  const doc = await openPdfjs(data);
  try {
    const out: { w: number; h: number }[] = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const vp = (await doc.getPage(i)).getViewport({ scale: 96 / 72 });
      out.push({ w: Math.round(vp.width * 100) / 100, h: Math.round(vp.height * 100) / 100 });
    }
    return out;
  } finally {
    await doc.destroy();
  }
}
