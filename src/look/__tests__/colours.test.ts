import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { EASY, GROUNDS, READABLE, contrast, lookColours } from '../colours.js';

it('makes every colour readable, on buttons and on light and dark pages', () => {
  const steps = [0, 51, 102, 119, 136, 153, 204, 255], weak: string[] = [];
  for (const r of steps) for (const g of steps) for (const b of steps) {
    const colour = '#' + [r, g, b].map(value => value.toString(16).padStart(2, '0')).join('');
    const look = lookColours(colour);
    expect(look.button).toBe(colour);
    if (contrast(look.button, look.buttonText) < READABLE) weak.push(colour + ' button');
    for (const ground of GROUNDS.light) if (contrast(look.light, ground) < EASY) weak.push(colour + ' light');
    for (const ground of GROUNDS.dark) if (contrast(look.dark, ground) < EASY) weak.push(colour + ' dark');
  }
  expect(weak).toEqual([]);
});

it('only changes a colour as far as it has to, and keeps its tone', () => {
  expect(lookColours('#174a80')).toEqual({ button: '#174a80', buttonText: '#ffffff', light: '#174a80', dark: expect.any(String) });
  const { light, dark, buttonText } = lookColours('#ffd400');
  expect(buttonText).toBe('#000000');
  expect(dark).toBe('#ffd400');
  expect(light).toMatch(/^#[0-9a-f]{6}$/);
  expect(contrast(light, GROUNDS.light[1])).toBeLessThan(7.5);
  expect(light.slice(5)).toBe('00');
});

it('measures against the colours that the pages really have', () => {
  const css = readFileSync(new URL('../../page/client/page.css', import.meta.url), 'utf8');
  const [light, dark] = css.split('\n').map(line => ['surface', 'background'].map(name => line.match(new RegExp(`--${name}: (#[0-9a-f]+)`))?.[1]));
  expect(light!.map(colour => colour!.length === 4 ? colour!.replace(/[0-9a-f]/g, '$&$&') : colour)).toEqual([...GROUNDS.light]);
  expect(dark).toEqual([...GROUNDS.dark]);
});
