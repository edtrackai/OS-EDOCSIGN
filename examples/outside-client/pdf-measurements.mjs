// Independent PDF.js measurements in displayed points, with the origin at the top left.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { getDocument, OPS, Util } from 'pdfjs-dist/legacy/build/pdf.mjs';

const identity = [1, 0, 0, 1, 0, 0];
const tolerance = 2;
const standardFontDataUrl = join(dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json')), 'standard_fonts') + '/';

function bounds(points) {
  const x = points.map(point => point[0]);
  const y = points.map(point => point[1]);
  return [Math.min(...x), Math.min(...y), Math.max(...x), Math.max(...y)];
}

async function measurePage(page) {
  const viewport = page.getViewport({ scale: 1 });
  const operators = await page.getOperatorList();
  const images = [];
  const stack = [];
  let matrix = identity;
  for (const [index, op] of operators.fnArray.entries()) {
    const args = operators.argsArray[index];
    if (op === OPS.save || op === OPS.paintFormXObjectBegin) {
      stack.push(matrix);
      if (op === OPS.paintFormXObjectBegin && args?.[0]) matrix = Util.transform(matrix, args[0]);
    } else if (op === OPS.restore || op === OPS.paintFormXObjectEnd) {
      assert.ok(stack.length, 'Unbalanced PDF graphics state');
      matrix = stack.pop();
    } else if (op === OPS.transform) {
      matrix = Util.transform(matrix, args);
    } else if (op === OPS.paintImageXObject || op === OPS.paintInlineImageXObject) {
      // A painted PDF image occupies the unit square under its current graphics matrix.
      const corners = [[0, 0], [1, 0], [1, 1], [0, 1]].map(point => {
        Util.applyTransform(point, matrix);
        return viewport.convertToViewportPoint(...point);
      });
      images.push({ corners, bounds: bounds(corners) });
    } else if ([OPS.paintImageXObjectRepeat, OPS.paintInlineImageXObjectGroup, OPS.paintImageMaskXObject,
      OPS.paintImageMaskXObjectGroup, OPS.paintImageMaskXObjectRepeat, OPS.paintSolidColorImageMask].includes(op)) {
      assert.fail('Unexpected image operator in test PDF: ' + op);
    }
  }
  assert.equal(stack.length, 0);
  const content = await page.getTextContent();
  const texts = content.items.filter(item => 'str' in item && item.str.trim()).map(item => {
    const [a, b, c, d, x, y] = item.transform;
    const horizontal = Math.hypot(a, b);
    const vertical = Math.hypot(c, d);
    const end = [x + a / horizontal * item.width, y + b / horizontal * item.width];
    const baseline = viewport.convertToViewportPoint(x, y);
    const baselineEnd = viewport.convertToViewportPoint(...end);
    const style = content.styles[item.fontName];
    assert.ok(Number.isFinite(style.ascent) && Number.isFinite(style.descent), 'Missing PDF text metrics');
    const corners = [[x, y], end].flatMap(([left, bottom]) =>
      [style.ascent, style.descent].map(factor =>
        viewport.convertToViewportPoint(left + c / vertical * item.height * factor,
          bottom + d / vertical * item.height * factor)));
    return { text: item.str, baseline, baselineEnd, bounds: bounds(corners) };
  });
  return { width: viewport.width, height: viewport.height, rotation: page.rotate, view: page.view, operatorCodes: [...operators.fnArray], images, texts };
}

export async function measurePdf(bytes) {
  const task = getDocument({ data: new Uint8Array(bytes), standardFontDataUrl });
  try {
    const doc = await task.promise;
    return await Promise.all(Array.from({ length: doc.numPages }, (_, i) => doc.getPage(i + 1).then(measurePage)));
  } finally { await task.destroy(); }
}

function close(actual, expected, label) {
  assert.equal(actual.length, expected.length, label);
  actual.forEach((value, index) =>
    assert.ok(Math.abs(value - expected[index]) <= tolerance,
      label + ': expected ' + expected[index] + ', measured ' + value));
}

function inside(actual, box) {
  const [left, top, right, bottom] = actual;
  assert.ok(left >= box.x - tolerance && top >= box.y - tolerance &&
    right <= box.x + box.width + tolerance && bottom <= box.y + box.height + tolerance,
  'Mark outside its box: ' + JSON.stringify({ actual, box }));
}

export function assertImagePosition(image, box, expectedBounds) {
  inside(image.bounds, box);
  close(image.bounds, expectedBounds, 'Image bounds');
  const [left, top, right, bottom] = expectedBounds;
  const expectedCorners = [[left, bottom], [right, bottom], [right, top], [left, top]];
  image.corners.forEach((corner, index) => close(corner, expectedCorners[index], 'Upright image corner'));
}

export function assertTextPosition(text, box, expectedBaseline) {
  inside(text.bounds, box);
  close(text.baseline, expectedBaseline, 'Text baseline');
  assert.ok(text.baselineEnd[0] > text.baseline[0], 'Text must run left to right');
  close([text.baselineEnd[1]], [expectedBaseline[1]], 'Upright text baseline end');
}

export function assertUnchangedPage(original, sealed) {
  assert.deepEqual(sealed, original);
}

export function assertPageGeometry(original, sealed) {
  assert.deepEqual([sealed.width, sealed.height, sealed.rotation, sealed.view],
    [original.width, original.height, original.rotation, original.view]);
}
