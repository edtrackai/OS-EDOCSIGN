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
    supported.has(char.codePointAt(0)) && simpleCharacter.test(char) && !/[\p{C}\p{M}]/u.test(char) && (!name || !/\p{S}/u.test(char))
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
export function textWidth(text, size) {
  const font = getFont();
  return font.layout(text).glyphs.reduce((sum,glyph)=>sum+glyph.advanceWidth,0)*size/font.unitsPerEm;
}

// Validate and stamp using the same glyph widths and two-line layout.
export function layoutText(text, box, measure = textWidth) {
  const size = Math.min(18,box.height*0.65,box.width/Math.max(measure(text,1),1));
  if (size >= minimumTextSize) return {size,lines:[text]};
  const tokens = text.match(/\[U\+[0-9A-F]+\]|./gu) ?? [];
  if (tokens.length < 2 || box.height < minimumTextSize*2.5) return;
  let low=1, high=tokens.length-1;
  while(low<high) {
    const middle=Math.floor((low+high)/2);
    if(measure(tokens.slice(0,middle).join(''),1)<measure(tokens.slice(middle).join(''),1)) low=middle+1;
    else high=middle;
  }
  let best;
  const candidates = new Set([low,low-1]);
  for(let i=0;i<tokens.length;i++) if(/\s/u.test(tokens[i])) candidates.add(i);
  for(const i of candidates) {
    if(i<=0 || i>=tokens.length) continue;
    const lines=[tokens.slice(0,i).join('').trimEnd(),tokens.slice(i).join('').trimStart()];
    if(!lines.every(Boolean)) continue;
    const size=Math.min(18,box.height/2.5,box.width/Math.max(...lines.map(line=>measure(line,1)),1));
    if(size>=minimumTextSize && (!best || size>best.size)) best={size,lines};
  }
  return best;
}
