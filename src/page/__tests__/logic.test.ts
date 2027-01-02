import { describe, expect, it } from 'vitest';
import { fitBox, point, percentages, sha256, singleAction, errorMessage } from '../client/logic.js';
import type { FieldInput } from '../../contract/index.js';

describe('displayed page coordinates', () => {
  const page = { widthPt: 792, heightPt: 612 };
  const box: FieldInput = { signer: 'one', type: 'signature', page: 1, x: 100, y: 200, width: 120, height: 40 };
  it('round trips across display scales for a rotated page', () => {
    const css = percentages(box, page);
    for (const scale of [.25, 1, 2]) {
      const rect = { left: 17, top: 38, width: page.widthPt * scale, height: page.heightPt * scale };
      const result = point(rect.left + css.left * rect.width / 100, rect.top + css.top * rect.height / 100, rect, page);
      expect(result.x).toBeCloseTo(box.x, 10);
      expect(result.y).toBeCloseTo(box.y, 10);
    }
  });
  it('keeps moved and resized boxes within the page', () => {
    expect(fitBox({ ...box, x: 900, y: -20, height: 1 }, page)).toEqual({ ...box, x: 672, y: 0, height: 18 });
  });
});

it('hashes the actual downloaded bytes', async () => {
  expect(await sha256(new TextEncoder().encode('abc').buffer)).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});

it('allows only one action until it completes, even after a failure', async () => {
  const run = singleAction();
  let release!: () => void;
  const work = run(() => new Promise<void>(resolve => { release = resolve; }));
  expect(await run(async () => 'duplicate')).toBeUndefined();
  release();
  await work;
  await expect(run(async () => { throw new Error('failed'); })).rejects.toThrow('failed');
  expect(await run(async () => 'retried')).toBe('retried');
});

it('maps link errors to fixed text', () => {
  expect(errorMessage('link_invalid')).toContain('expired');
  expect(errorMessage('not_your_turn')).toContain('not your turn');
  expect(errorMessage('connection')).toContain('Connection lost');
  expect(errorMessage('<script>')).not.toContain('<script>');
});

it('matches contract box dimensions and detects overlapping placement fields', async () => {
  const { boxLimit, boxMinimum, dragBox, overlappingBoxes } = await import('../client/logic.js');
  const { LIMITS } = await import('../../contract/index.js');
  expect(boxLimit('signature')).toEqual(LIMITS.signatureBoxPt);
  expect(boxLimit('date')).toEqual(LIMITS.textBoxPt);
  expect(boxLimit('name')).toEqual(LIMITS.textBoxPt);
  expect([boxLimit('blank'), boxMinimum('blank')]).toEqual([LIMITS.blankBoxPt, LIMITS.blankBoxMinPt]);
  expect([boxLimit('answer'), boxMinimum('answer')]).toEqual([LIMITS.blankBoxPt, LIMITS.blankBoxMinPt]);
  expect([boxLimit('checkbox'), boxMinimum('checkbox')]).toEqual([LIMITS.checkboxPt, LIMITS.checkboxMinPt]);
  expect([boxLimit('initials'), boxMinimum('initials')]).toEqual([LIMITS.initialsBoxPt, LIMITS.initialsBoxMinPt]);
  const field: FieldInput = {signer:'one',type:'name',page:1,x:10,y:10,width:100,height:30};
  const page = {widthPt:600,heightPt:800};
  expect(fitBox({...field,width:1000,height:1000},page)).toMatchObject({width:300,height:40});
  expect(dragBox(field,page,{x:500,y:500},'resize')).toMatchObject({width:300,height:40});
  expect(overlappingBoxes([field,{...field,x:109}])).toEqual([1,0]);
  expect(overlappingBoxes([field,{...field,x:110}])).toBeNull();
});

it('chooses a free visible spot rather than overlapping another box', async () => {
  const { freeBox } = await import('../client/logic.js');
  const page={widthPt:400,heightPt:400};
  const box: FieldInput={signer:'one',type:'signature',page:1,x:12,y:12,width:120,height:36};
  const added=freeBox(box,page,[box],{x:0,y:0,width:400,height:200});
  expect(added).not.toEqual(box);
  expect(added!.y+added!.height).toBeLessThanOrEqual(200);
});

it('refuses a correct-length file with the wrong hash and a truncated file', async () => {
  const {verifyFile}=await import('../client/logic.js');
  const bytes=new TextEncoder().encode('abc').buffer;
  const hash=await sha256(bytes);
  await expect(verifyFile(bytes,3,hash)).resolves.toBe(bytes);
  await expect(verifyFile(bytes,2,hash)).rejects.toMatchObject({code:'hash'});
  await expect(verifyFile(bytes,3,'0'.repeat(64))).rejects.toMatchObject({code:'hash'});
});
