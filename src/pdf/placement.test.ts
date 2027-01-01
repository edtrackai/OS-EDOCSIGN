import { expect, it } from 'vitest';
import { PDFDocument, PDFName, PDFNumber, degrees } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { engine, fixture } from './fixtures.js';

it('places upright text on every rotation, offset crops, mixed sizes and UserUnit', async () => {
  const pdf = await PDFDocument.create();
  for (const [index, rotation] of [0,90,180,270].entries()) {
    const page = pdf.addPage([400 + index * 20, 600]);
    page.setCropBox(20,40,300 + index * 20,500);
    page.setRotation(degrees(rotation));
    page.node.set(PDFName.of('UserUnit'), PDFNumber.of(2));
  }
  const input = await fixture(pdf);
  expect((await engine.inspect(input.presented)).pages).toEqual([
    { widthPt: 600, heightPt: 1000 }, { widthPt: 1000, heightPt: 640 },
    { widthPt: 680, heightPt: 1000 }, { widthPt: 1000, heightPt: 720 },
  ]);
  input.placement = { mode: 'fields', fields: [0,1,2,3].map(index => ({ id: String(index), signerId: 'one', page: index+1, type: 'signature', x: 40, y: 60, width: 200, height: 40 })) };
  const sealed = await engine.seal(input);
  const doc = await getDocument({ data: sealed.sealed }).promise;
  try {
    for (let index = 1; index <= 4; index++) {
      const page = await doc.getPage(index);
      const viewport = page.getViewport({ scale: 1 });
      const items = (await page.getTextContent()).items;
      const text = items.find(item => 'str' in item && item.str === 'Épreuve');
      expect(text).toBeDefined();
      if (!text || !('str' in text)) throw new Error('Missing mark');
      const [x,y] = viewport.convertToViewportPoint(text.transform[4],text.transform[5]);
      expect(x).toBeCloseTo(40); expect(y).toBeCloseTo(90);
      const [endX,endY] = viewport.convertToViewportPoint(text.transform[4]+text.transform[0],text.transform[5]+text.transform[1]);
      expect(endX).toBeGreaterThan(x!); expect(endY).toBeCloseTo(y!);
    }
  } finally { await doc.cleanup(); }
}, 15000);
