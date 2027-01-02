import { crc32, deflateSync, inflateSync } from 'node:zlib';
import { expect, it } from 'vitest';
import { LIMITS } from '../contract/index.js';
import { createPdfEngine } from './index.js';
import { assemble, chunk, drawPng, end, header, makePng } from './png-fixtures.js';

const engine = createPdfEngine();
const refused = async (png: Uint8Array, message: RegExp) => expect(engine.redrawLogo(png)).rejects.toMatchObject({ code: 'invalid_request', issues: [{ path: 'logo', message: expect.stringMatching(message) }] });
const unreadable = /not a PNG picture/;
/** Reads the answer with code of its own: the size, the names of the parts and the colour of each point. */
function read(png: Uint8Array) {
  const bytes = Buffer.from(png), parts: string[] = [], data: Buffer[] = [];
  for (let at = 8; at < bytes.length;) {
    const length = bytes.readUInt32BE(at), type = bytes.toString('latin1', at + 4, at + 8);
    expect(bytes.readUInt32BE(at + 8 + length)).toBe(crc32(bytes.subarray(at + 4, at + 8 + length)));
    parts.push(type); if (type === 'IDAT') data.push(bytes.subarray(at + 8, at + 8 + length));
    at += length + 12;
  }
  const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20), raw = inflateSync(Buffer.concat(data)), points = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) for (let i = 0; i < width * 3; i++) {
    const at = y * width * 3 + i, left = i >= 3 ? points[at-3]! : 0, up = y ? points[at - width*3]! : 0, diagonal = y && i >= 3 ? points[at - width*3 - 3]! : 0;
    const guess = left + up - diagonal, [a, b, c] = [left, up, diagonal].map(value => Math.abs(guess - value)) as [number, number, number];
    points[at] = raw[y * (width * 3 + 1) + 1 + i]! + [0, left, up, (left + up) >> 1, a <= b && a <= c ? left : b <= c ? up : diagonal][raw[y * (width * 3 + 1)]!]!;
  }
  return { width, height, parts, at: (x: number, y: number) => [...points.subarray((y * width + x) * 3, (y * width + x) * 3 + 3)] };
}

it('makes a new picture with nothing else of the file in it', async () => {
  const colour = (x: number, y: number) => [x * 6 % 256, y * 12 % 256, (x + y) % 256, 255] as const;
  const plain = drawPng(40, 20, colour), secret = 'GPS 51.5 -0.1 somebody@example.com';
  const more = Buffer.concat([plain.subarray(0, 33), chunk('tEXt', Buffer.from('Comment\0' + secret)), chunk('eXIf', Buffer.from(secret)), plain.subarray(33)]);
  const { png, width, height } = await engine.redrawLogo(more);
  const made = read(png);
  expect([width, height, made.width, made.height, made.parts]).toEqual([40, 20, 40, 20, ['IHDR', 'IDAT', 'IEND']]);
  for (const [x, y] of [[0, 0], [39, 0], [7, 13], [39, 19]] as const) expect(made.at(x, y)).toEqual(colour(x, y).slice(0, 3));
  expect(Buffer.from(png).includes('example.com')).toBe(false);
});

it('reads every kind of PNG', async () => {
  for (const [colour, depths] of [[0, [1, 2, 4, 8, 16]], [2, [8, 16]], [3, [1, 2, 4, 8]], [4, [8, 16]], [6, [8, 16]]] as const)
    for (const depth of depths) for (const interlaced of [false, true]) {
      const { png, rgb } = makePng(colour, depth, false, interlaced), made = read((await engine.redrawLogo(png)).png);
      expect([made.at(0, 0), made.at(3, 4)], colour + ' ' + depth + ' ' + interlaced).toEqual([[...rgb.subarray(0, 3)], [...rgb.subarray(39 * 3, 39 * 3 + 3)]]);
    }
}, 60_000);

it('fills what can be seen through with white, or with dark when the logo is easier to see on that', async () => {
  const ring = (...colour: [number, number, number]) => drawPng(60, 24, (x, y) => x > 4 && x < 55 && y > 4 && y < 19 && !(x > 20 && x < 40 && y > 9 && y < 14) ? [...colour, 255] : [0, 0, 0, 0]);
  const white = [255, 255, 255], dark = [0x20, 0x26, 0x2d];
  for (const [colour, ground] of [[[20, 30, 90], white], [[255, 255, 255], dark], [[250, 240, 120], dark], [[220, 100, 0], white], [[128, 128, 128], white]] as const) {
    const made = read((await engine.redrawLogo(ring(...colour as [number, number, number]))).png);
    // A small edge of the same colour goes around it.
    expect([made.width, made.height]).toEqual([64, 28]);
    expect([made.at(0, 0), made.at(32, 14), made.at(10, 10)], String(colour)).toEqual([[...ground], [...ground], [...colour]]);
  }
  // White letters inside a dark sign are easy to see on white too.
  const sign = drawPng(60, 24, (x, y) => x < 4 || x > 55 ? [0, 0, 0, 0] : x > 20 && x < 40 && y > 8 && y < 14 ? [255, 255, 255, 255] : [20, 30, 90, 255]);
  expect(read((await engine.redrawLogo(sign)).png).at(0, 0)).toEqual([255, 255, 255]);
  // Pale all over: white that is a third solid can hardly be seen on white. Black like that is fine there.
  const pale = (shade: number, solid: number) => drawPng(60, 24, (x, y) => x > 4 && x < 55 && y > 4 && y < 19 ? [shade, shade, shade, solid] : [0, 0, 0, 0]);
  for (const solid of [40, 90, 127]) {
    expect(read((await engine.redrawLogo(pale(255, solid))).png).at(0, 0), 'white ' + solid).toEqual(dark);
    expect(read((await engine.redrawLogo(pale(0, solid))).png).at(0, 0), 'black ' + solid).toEqual(white);
  }
  // A soft shadow is not the outline of a white logo.
  const shadow = drawPng(60, 24, (x, y) => x > 9 && x < 50 && y > 6 && y < 17 ? [255, 255, 255, 255] : x > 5 && x < 54 && y > 2 && y < 21 ? [0, 0, 0, 60] : [0, 0, 0, 0]);
  expect(read((await engine.redrawLogo(shadow)).png).at(0, 0)).toEqual(dark);
  const half = read((await engine.redrawLogo(drawPng(12, 12, () => [0, 0, 0, 128]))).png);
  expect(half.at(6, 6)).toEqual([127, 127, 127]);
});

it('refuses a picture that is too large, empty or not a PNG, and says what to do', async () => {
  await refused(drawPng(601, 10, () => [0, 0, 0, 255]), /601 by 10 pixels\. Use one of at most 600 by 200/);
  await refused(drawPng(10, 201, () => [0, 0, 0, 255]), /10 by 201/);
  await refused(drawPng(40, 20, () => [0, 0, 0, 3]), /empty/);
  await refused(new Uint8Array(LIMITS.logoBytes + 1), /at most 200 kB/);
  for (const wrong of [Buffer.alloc(0), Buffer.from('<svg onload="alert(1)"/>'.repeat(9)), Buffer.from([0xff, 0xd8, 0xff, ...Array(90).fill(0)])]) await refused(wrong, unreadable);
  expect(await engine.redrawLogo(drawPng(600, 200, (x, y) => [x % 7 ? 255 : 0, y % 256, 90, 255]))).toMatchObject({ width: 600, height: 200 });
  // It packs well as it was sent and badly as it is kept.
  let state = 7;
  const noise = () => (state = Math.imul(state, 1103515245) + 12345 >>> 0) >>> 16 & 1;
  const speckled = assemble(header(3, 1, 600, 200), chunk('PLTE', Buffer.from([1, 2, 3, 250, 251, 252])), chunk('IDAT', deflateSync(Buffer.concat(Array.from({ length: 200 }, () => Buffer.from([0, ...Array.from({ length: 75 }, () => Array.from({ length: 8 }, noise).reduce((byte, bit) => byte * 2 + bit, 0))]))))), end);
  expect(speckled.length).toBeLessThan(20_000);
  expect((await engine.redrawLogo(speckled)).png.length).toBeLessThanOrEqual(LIMITS.logoBytes);
});

it('refuses hostile pictures quickly, and works on afterwards', async () => {
  const wide = 40, rows = Buffer.alloc((wide * 4 + 1) * 20, 1), good = deflateSync(rows), bomb = deflateSync(Buffer.alloc(100 * 1024 * 1024));
  const hostile: [string, Buffer, RegExp][] = [
    // More than the header says, less than it says, and far more.
    ['a longer picture', assemble(header(6, 8, wide, 19), chunk('IDAT', good), end), unreadable],
    ['a shorter picture', assemble(header(6, 8, wide, 21), chunk('IDAT', good), end), unreadable],
    ['endless data', assemble(header(6, 8, wide, 20), chunk('IDAT', bomb.subarray(0, 190_000)), end), unreadable],
    ['a large picture behind a small size', assemble(header(6, 8, 1, 1), chunk('IDAT', bomb), end), unreadable],
    ['a huge size', assemble(header(6, 8, 0x7fffffff, 0x7fffffff), chunk('IDAT', good), end), /2147483647 by 2147483647 pixels/],
    ['a large size', assemble(header(6, 8, 4000, 1000), chunk('IDAT', bomb), end), /4000 by 1000/],
    ['something after the end', Buffer.concat([drawPng(wide, 20, () => [1, 2, 3, 255]), Buffer.from('more')]), unreadable],
    ['something after the picture data', assemble(header(6, 8, wide, 20), chunk('IDAT', Buffer.concat([good, Buffer.alloc(1000)])), end), unreadable],
    ['an animation', assemble(header(6, 8, wide, 20), chunk('acTL', Buffer.alloc(8)), chunk('IDAT', good), end), unreadable],
    ['a part whose length lies', assemble(header(6, 8, wide, 20), Buffer.from([0x7f, 0xff, 0xff, 0xff, ...Buffer.from('IDAT')]), good, end), unreadable],
    ['an unknown part that matters', assemble(header(6, 8, wide, 20), chunk('XXXX', Buffer.alloc(8)), chunk('IDAT', good), end), unreadable],
    ['two headers', assemble(header(6, 8, wide, 20), header(6, 8, wide, 20), chunk('IDAT', good), end), unreadable],
    ['no end', assemble(header(6, 8, wide, 20), chunk('IDAT', good)), unreadable],
    ['a palette that is too short', assemble(header(3, 8, wide, 1), chunk('PLTE', Buffer.alloc(3)), chunk('IDAT', deflateSync(Buffer.from([0, ...Array(wide).fill(200)]))), end), unreadable],
  ];
  for (const [what, png, message] of hostile) {
    const began = performance.now();
    await refused(png, message).catch(error => { throw new Error(what, { cause: error }); });
    expect(performance.now() - began, what).toBeLessThan(4000);
  }
  // Thousands of tiny parts are allowed in a PNG. They must not take long.
  const began = performance.now(), flat = deflateSync(Buffer.alloc((wide * 4 + 1) * 20, 0), { level: 0 });
  const tiny = [...flat].map(byte => chunk('IDAT', Buffer.from([byte]))), notes = Array.from({ length: 10_000 }, () => chunk('tEXt', Buffer.alloc(0)));
  await refused(assemble(header(6, 8, wide, 20), ...notes, ...tiny, end), /empty/);
  expect(performance.now() - began).toBeLessThan(4000);
  // Words that unpack to a lot are never unpacked.
  const note = assemble(header(2, 8, 1, 1), chunk('zTXt', Buffer.concat([Buffer.from('a\0\0'), bomb.subarray(0, 100_000)])), chunk('IDAT', deflateSync(Buffer.from([0, 9, 9, 9]))), end);
  expect(read((await engine.redrawLogo(note)).png).at(0, 0)).toEqual([9, 9, 9]);
}, 60_000);

it('does not let waiting logos hold up a drawn signature', async () => {
  const logo = drawPng(600, 200, (x, y) => [x % 256, y, x * y % 256, 255]);
  const order: string[] = [];
  const logos = Array.from({ length: 12 }, () => engine.redrawLogo(logo).then(() => order.push('logo'), error => { expect(error).toMatchObject({ code: 'unavailable' }); order.push('refused'); }));
  const ink = drawPng(300, 100, (x, y) => [0, 0, 0, Math.abs(y - 50) < 6 && x > 20 && x < 280 ? 255 : 0]);
  await engine.assertSignatureImage(ink).then(() => order.push('signature'));
  await Promise.all(logos);
  // One is worked on and four wait. Everybody else is told to come back, and the signature is before those that wait.
  expect(order.filter(what => what === 'refused')).toHaveLength(7);
  expect(order.slice(order.indexOf('signature') + 1).filter(what => what === 'logo').length).toBeGreaterThanOrEqual(3);
}, 30_000);
