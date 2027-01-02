/** The small part of DER that a signature needs: writing everything, and reading what others send without trusting it. */

export function der(tag: number, ...parts: readonly Uint8Array[]): Buffer {
  const body = Buffer.concat(parts);
  if (body.length < 0x80) return Buffer.concat([Buffer.from([tag, body.length]), body]);
  let length = body.length.toString(16);
  if (length.length % 2) length = '0' + length;
  const size = Buffer.from(length, 'hex');
  return Buffer.concat([Buffer.from([tag, 0x80 | size.length]), size, body]);
}

export const sequence = (...parts: readonly Uint8Array[]) => der(0x30, ...parts);
/** DER wants the members of a set in the order of their bytes. */
export const setOf = (...parts: readonly Uint8Array[]) => der(0x31, ...[...parts].sort(Buffer.compare));
export const octets = (value: Uint8Array) => der(0x04, value);
export const NULL = der(0x05);

/** A whole number that is not negative. */
export function integer(value: Uint8Array | number): Buffer {
  let bytes = typeof value === 'number' ? Buffer.from([value]) : Buffer.from(value);
  while (bytes.length > 1 && bytes[0] === 0 && bytes[1]! < 0x80) bytes = bytes.subarray(1);
  return der(0x02, ...(bytes[0]! >= 0x80 ? [Buffer.from([0])] : []), bytes);
}

export function oid(text: string): Buffer {
  const [first, second, ...rest] = text.split('.').map(Number) as [number, number, ...number[]];
  const bytes = [first * 40 + second, ...rest].flatMap(arc => {
    const septets = [arc % 128];
    for (let left = Math.floor(arc / 128); left; left = Math.floor(left / 128)) septets.unshift(left % 128 | 0x80);
    return septets;
  });
  return der(0x06, Buffer.from(bytes));
}

export class DerError extends Error {}

/** `bytes` is the whole item, `body` what is in it. Both are views of the input and not copies. */
export interface DerItem { tag: number; body: Buffer; bytes: Buffer }

function readItem(input: Buffer, start: number): DerItem {
  const tag = input[start], first = input[start + 1];
  if (tag === undefined || first === undefined || (tag & 0x1f) === 0x1f) throw new DerError();
  let at = start + 2, length = first;
  if (first >= 0x80) {
    const size = first - 0x80;
    if (size < 1 || size > 4 || at + size > input.length) throw new DerError();
    length = input.readUIntBE(at, size);
    // DER has exactly one way to write a length, the shortest one.
    if (length < 0x80 || input[at] === 0) throw new DerError();
    at += size;
  }
  if (length > input.length - at) throw new DerError();
  return { tag, body: input.subarray(at, at + length), bytes: input.subarray(start, at + length) };
}

/** Reads one item that fills the whole input. */
export function readDer(input: Uint8Array): DerItem {
  const bytes = Buffer.from(input.buffer, input.byteOffset, input.byteLength), item = readItem(bytes, 0);
  if (item.bytes.length !== bytes.length) throw new DerError();
  return item;
}

/** The items inside one item, one level down. */
export function children(item: DerItem, tag?: number): DerItem[] {
  if (!(item.tag & 0x20) || (tag !== undefined && item.tag !== tag)) throw new DerError();
  const found: DerItem[] = [];
  for (let at = 0; at < item.body.length; at += found.at(-1)!.bytes.length) found.push(readItem(item.body, at));
  return found;
}

/** The one item that has to be there. */
export function need(item: DerItem | undefined, tag?: number): DerItem {
  if (!item || (tag !== undefined && item.tag !== tag)) throw new DerError();
  return item;
}
