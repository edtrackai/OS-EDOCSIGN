import { expect, it } from 'vitest';
import { dragBox, fitBox, point } from '../client/logic.js';
import type { FieldInput } from '../../contract/index.js';

const page = { widthPt: 792, heightPt: 612 };
const box: FieldInput = { signer: 'one', type: 'signature', page: 1, x: 100, y: 200, width: 120, height: 40 };

it('moves a box by the same PDF points at any displayed scale', () => {
  for (const scale of [.25, 1, 2]) {
    const rect = { left: 13, top: 23, width: page.widthPt * scale, height: page.heightPt * scale };
    const start = point(13 + 105 * scale, 23 + 210 * scale, rect, page);
    const end = point(13 + 140 * scale, 23 + 190 * scale, rect, page);
    const result = dragBox(box, page, { x: end.x - start.x, y: end.y - start.y }, 'move');
    expect(result.x).toBeCloseTo(135);
    expect(result.y).toBeCloseTo(180);
    expect(result.width).toBe(120);
    expect(result.height).toBe(40);
  }
});

it('resizes from the corner without moving the opposite corner or exceeding page limits', () => {
  expect(dragBox(box, page, { x: 25, y: 10 }, 'resize')).toEqual({ ...box, width: 145, height: 50 });
  expect(dragBox(box, page, { x: -500, y: 1000 }, 'resize')).toEqual({ ...box, width: 60, height: 120 });
  expect(dragBox(box, page, { x: 1000, y: -500 }, 'move')).toEqual({ ...box, x: 672, y: 0 });
});

it('clamps both numeric and pointer resizing to the minimum for the field type', () => {
  for (const type of ['signature', 'name', 'date'] as const) {
    const minimum = type === 'signature' ? {width:60,height:18} : {width:40,height:10};
    expect(fitBox({...box,type,width:1,height:1},page)).toMatchObject(minimum);
    expect(dragBox({...box,type},page,{x:-500,y:-500},'resize')).toMatchObject(minimum);
  }
});
