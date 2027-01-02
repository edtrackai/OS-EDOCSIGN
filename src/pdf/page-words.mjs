import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const pdfjsRoot = dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
// Lines to write on. The reader only knows where a run of text starts and ends, so a run that also has
// words in it is left alone: a wrong refusal would leave a manager without a way on.
const filler = /[._\u00b7\u2024-\u2026]{2,}|\u2026|[-\u2013\u2014]{3,}|\s{3,}/u;

/** The first words of a page that each box covers. `boxes` and `pages` use points from the top-left corner. */
export async function coveredWords(bytes, pages, boxes) {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const loading = getDocument({ data: new Uint8Array(bytes), verbosity: 0, standardFontDataUrl: join(pdfjsRoot, 'standard_fonts') + '/',
    cMapUrl: join(pdfjsRoot, 'cmaps') + '/', cMapPacked: true, useSystemFonts: false, disableFontFace: true, isEvalSupported: false, stopAtErrors: true });
  const found = [];
  try {
    const pdf = await loading.promise;
    for (const number of new Set(boxes.map(box => box.page))) {
      const page = await pdf.getPage(number), viewport = page.getViewport({ scale: 1 });
      const unit = pages[number - 1].widthPt / viewport.width, here = boxes.filter(box => box.page === number);
      for (const { str = '', transform, width, height } of (await page.getTextContent()).items) {
        if (!str.trim() || filler.test(str) || !(width > 0) || !(height > 0)) continue;
        const [a, b, c, d, x, y] = transform, along = Math.hypot(a, b), up = Math.hypot(c, d);
        if (!along || !up) continue;
        // Small steps keep slanted text from counting as one large square.
        const steps = Math.min(1000, Math.ceil(width / height));
        for (let step = 0; step < steps; step++) {
          const corners = [[step, 0], [step + 1, 0], [step, 0.6], [step + 1, 0.6]].map(([part, high]) => viewport.convertToViewportPoint(
            x + a / along * width * part / steps + c / up * height * high, y + b / along * width * part / steps + d / up * height * high).map(value => value * unit));
          const xs = corners.map(corner => corner[0]), ys = corners.map(corner => corner[1]);
          for (const box of here) if (Math.min(box.x + box.width, Math.max(...xs)) - Math.max(box.x, Math.min(...xs)) > 1 &&
              Math.min(box.y + box.height, Math.max(...ys)) - Math.max(box.y, Math.min(...ys)) > 1 && !found.some(each => each.box === box))
            found.push({ box, words: str.replace(/[\p{C}\s]+/gu, ' ').trim().slice(0, 60) });
        }
      }
      page.cleanup();
    }
  } finally { await loading.destroy(); }
  return found;
}
