import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import fontkit from '@pdf-lib/fontkit';

let font;
function getFont() {
  if (!font) {
    const bytes = readFileSync(new URL('./DejaVuSans.ttf', import.meta.url));
    // Check the whole bundled file, including tables parsed lazily by fontkit.
    if (createHash('sha256').update(bytes).digest('hex') !== '57f73e11f51999432bf7ab22ce55b6f945d5eca1bf824404cfa9ec2e3718c84e')
      throw new Error('Bundled PDF font checksum mismatch');
    font = fontkit.create(bytes);
  }
  return font;
}
let supportedCharacters;
export function fontCharacters() {
  supportedCharacters ??= getFont().characterSet;
  return supportedCharacters;
}

// Only scripts rendered correctly by simple left-to-right glyph placement.
// NFC handles precomposed accents; other characters have visible code points.
const simpleCharacter = /[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{Script=Common}]/u;
export function printable(text, supported, name = false) {
  return [...String(text).normalize('NFC')].map(char =>
    supported.has(char.codePointAt(0)) && simpleCharacter.test(char) && !/[\p{C}\p{M}\p{Zl}\p{Zp}\ufffc]/u.test(char) && (!name || !/\p{S}/u.test(char))
      ? char : `[U+${char.codePointAt(0).toString(16).toUpperCase()}]`).join('');
}

export function typedSignatureSupported(name, supported) {
  return /\p{L}/u.test(name) && !/\p{S}/u.test(name) && printable(name, supported) === name.normalize('NFC');
}

export function formatDate(instant) {
  return `${new Date(instant).toISOString().slice(0,10)} UTC`;
}

export const minimumTextSize = 6;
export const signaturePageNameBox = {width:511,height:24};
export const signaturePageMarkBox = {width:511,height:110};
const letters = new Map();
/** The width of one letter in units of the font, and whether it is Latin. Nothing when that depends on its neighbours. */
function about(letter) {
  let known = letters.get(letter);
  if (!known) letters.set(letter, known = { units: getFont().glyphForCodePoint(letter.codePointAt(0)).advanceWidth,
    latin: /\p{Script=Latin}/u.test(letter) || (/[\p{Script=Common}\p{Script=Inherited}]/u.test(letter) ? undefined : false) });
  return known;
}
/**
 * All letters side by side, in units of the font, and no longer than it takes to see that it is more than `most`.
 * Shaping a long text takes a thousand times as long, and nobody else gets an answer from the service meanwhile.
 */
function unitsOf(text, most = Infinity) {
  let units = 0;
  for (const letter of text) if ((units += about(letter).units) > most) break;
  return units;
}
let pairSaving;
/**
 * The widths of the first part up to each place, or of the rest from there, exactly as the font shapes them.
 * Two f's become one narrower sign, but only when the first letter that belongs to a script is Latin. Only
 * the tone marks of phonetic writing are joined too, and they are never part of a name.
 */
function shapedWidths(parts, rest = false) {
  pairSaving ??= 2 * about('f').units - getFont().layout('ff').glyphs.reduce((sum, glyph) => sum + glyph.advanceWidth, 0);
  const widths = [0];
  let units = 0, run = 0, saved = 0, latin;
  for (const part of rest ? parts.toReversed() : parts) {
    units += unitsOf(part);
    run = part === 'f' ? run + 1 : 0;
    if (run && run % 2 === 0) saved += pairSaving;
    // The code of a letter without a glyph, for example [U+738B], begins with a Latin one.
    const own = part.length > 2 || about(part).latin;
    latin = rest ? own ?? latin : latin ?? own;
    widths.push(units - (latin ? saved : 0));
  }
  return rest ? widths.reverse() : widths;
}
export const textWidth = (text, size) => shapedWidths([...text]).at(-1) * size / getFont().unitsPerEm;

/** How much room one line needs, and where its letters stand, as parts of the text size. */
export const lineHeight = 1.2, lineAscent = 0.95, lineDescent = 0.25;

/**
 * The lines of a filled-in text at exactly this size, or nothing when it does not fit. Without `several`
 * it stays on one line. Only a word that is wider than the whole box is broken. It reads no more of the
 * text than the box can hold, and a line is never wider than its letters side by side.
 */
export function fixedLines(text, size, box, several) {
  const room = Math.max(0, (box.width - 2) * getFont().unitsPerEm / size), most = Math.floor((box.height + 0.01) / (size * lineHeight));
  if (!several) return most >= 1 && unitsOf(text, room) <= room ? [text] : undefined;
  const lines = [];
  for (const paragraph of text.split('\n')) {
    let line = '', used = 0;
    for (const word of paragraph.split(' ')) {
      const space = line ? unitsOf(' ') : 0, units = unitsOf(word, room);
      if (used + space + units <= room) { line += (line ? ' ' : '') + word; used += space + units; continue; }
      if (line) lines.push(line);
      if (lines.length >= most) return;
      line = ''; used = 0;
      if (units <= room) { line = word; used = units; continue; }
      for (const [part] of word.matchAll(/\[U\+[0-9A-F]+\]|./gu)) {
        const more = unitsOf(part, room);
        if (more > room) return;
        if (used + more > room) { lines.push(line); if (lines.length >= most) return; line = ''; used = 0; }
        line += part; used += more;
      }
    }
    lines.push(line);
    if (lines.length > most) return;
  }
  return lines;
}

// Validate and stamp using the same glyph widths and two-line layout.
export function layoutText(text, box, measure = textWidth) {
  const sizeOf = width => Math.min(18,box.height/2.5,box.width/Math.max(width,1));
  const size = Math.min(18,box.height*0.65,box.width/Math.max(measure(text,1),1));
  if (size >= minimumTextSize) return {size,lines:[text]};
  const tokens = text.match(/\[U\+[0-9A-F]+\]|./gu) ?? [];
  if (tokens.length < 2 || box.height < minimumTextSize*2.5) return;
  const before = shapedWidths(tokens), after = shapedWidths(tokens,true), space = tokens.map(token => /\s/u.test(token));
  let low=1, high=tokens.length-1;
  while(low<high) {
    const middle=Math.floor((low+high)/2);
    if(before[middle]<after[middle]) low=middle+1;
    else high=middle;
  }
  let best;
  for(const i of new Set([low,low-1,...space.keys().filter(i => space[i])])) {
    let end=i, start=i;
    while(end>0 && space[end-1]) end--;
    while(space[start]) start++;
    if(end===0 || start>=tokens.length) continue;
    const size=sizeOf(Math.max(before[end],after[start])/getFont().unitsPerEm);
    if(size>=minimumTextSize && (!best || size>best.size)) best={size,lines:[tokens.slice(0,end).join(''),tokens.slice(start).join('')]};
  }
  return best && {...best,size:sizeOf(Math.max(...best.lines.map(line=>measure(line,1))))};
}
