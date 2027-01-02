import type { Frame, Page } from 'playwright-core';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { databaseUrl } from '../../store/__tests__/database.js';
import { until } from '../../__tests__/integration-fixture.js';
import { officeBrowser } from './browser-fixture.js';

// Somebody who never did this before puts a box where it belongs, and finds a document again in the list.
let b: Awaited<ReturnType<typeof officeBrowser>>;
beforeAll(async () => { if (databaseUrl) b = await officeBrowser(); }, 60_000);
afterAll(async () => { await b?.close(); }, 30_000);
const check = (name: string, run: () => Promise<void>) => test.skipIf(!databaseUrl)(name, async () => {
  b.state.problems.length = 0;
  try { await run(); } catch (error) { await b.failed('placing-' + name.replace(/\W+/g, '-').slice(0, 40)); throw error; }
  expect(b.state.problems).toEqual([]);
}, 90_000);
const press = (on: Frame, name: string) => on.getByRole('button', { name, exact: true }).click();
const count = async (on: Frame) => await on.getByLabel('Choose a box to edit').locator('option').count() - 1;
const at = async (on: Frame) => Promise.all(['Left', 'Top', 'Width', 'Height'].map(async name => Number(await on.getByLabel(name + ' (points)').inputValue())));

async function placing({ width = 1280, height = 900, touch = false } = {}): Promise<[Page, Frame]> {
  const page = await b.software({ width, touch });
  await page.setViewportSize({ width, height });
  const office = await b.screens(page);
  await press(office, 'New document');
  await office.getByLabel('PDF file, up to 20 MB').setInputFiles(b.pdf);
  await b.fill(office, ['Ada Signer', 'ada@example.com']);
  await press(office, 'Next: where they sign');
  await press(office, 'Put boxes on the document');
  await until(async () => await office.getByRole('button', { name: 'Add box to this page' }).isEnabled() || undefined);
  return [page, office];
}
/** A place on the page, in points, as a place on the screen. */
async function spot(office: Frame, x: number, y: number) {
  const area = (await office.locator('.page').boundingBox())!, scale = area.width / (await office.evaluate<number>("Number(document.querySelector('.page').style.aspectRatio.split('/')[0])"));
  return [area.x + x * scale, area.y + y * scale] as const;
}
/** Firefox and WebKit give the place of the mouse in whole pixels. */
const near = (is: number[], wanted: number[]) => is.forEach((value, n) => expect(Math.abs(value - wanted[n]!), is.join()).toBeLessThanOrEqual(1.01));
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const inView = (office: Frame, selector: string) => office.evaluate<boolean>(`(() => { const box = document.querySelector('${selector}').getBoundingClientRect(), found = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
  return box.top >= 0 && box.bottom <= innerHeight && Boolean(found?.closest('${selector}')); })()`);

check('one press on the line puts the box there, and moving it makes no other one', async () => {
  const [page, office] = await placing();
  await office.locator('.page-frame').scrollIntoViewIfNeeded();
  await page.mouse.click(...await spot(office, 200, 150));
  near(await at(office), [140, 114, 120, 36]);
  await office.getByRole('status').filter({ hasText: 'Added: box 1 for Ada Signer.' }).waitFor();
  // Dragging ends with a click on the page. So does a press on a box that is there already.
  await page.mouse.move(...await spot(office, 200, 130)); await page.mouse.down();
  await page.mouse.move(...await spot(office, 260, 180), { steps: 4 }); await page.mouse.up();
  expect(await count(office)).toBe(1);
  near(await at(office), [200, 164, 120, 36]);
  // There and back ten times it stands where it stood.
  const stood = await at(office);
  for (let n = 0; n < 20; n++) {
    const [from, to] = n % 2 ? [[190, 210], [260, 180]] as const : [[260, 180], [190, 210]] as const;
    await page.mouse.move(...await spot(office, from[0], from[1])); await page.mouse.down();
    await page.mouse.move(...await spot(office, to[0], to[1]), { steps: 3 }); await page.mouse.up();
  }
  near(await at(office), stood);
  await page.mouse.click(...await spot(office, 260, 180));
  await wait(600);
  // Neither is a pull across the empty page a press.
  await page.mouse.move(...await spot(office, 60, 60)); await page.mouse.down();
  await page.mouse.move(...await spot(office, 160, 90), { steps: 4 }); await page.mouse.up();
  expect(await count(office)).toBe(1);
  await office.getByLabel('Box type').selectOption({ label: 'Tick box' });
  await page.mouse.click(...await spot(office, 100, 250));
  near(await at(office), [93, 243, 14, 14]);
  await page.close();
});

check('a double click or two quick taps make one box, nothing moves below them, and it can be taken back at once', async () => {
  for (const [width, height] of [[1280, 900], [900, 900], [320, 640]] as const) for (const touch of [false, true]) {
    const [page, office] = await placing({ width, height, touch }), at = `${width} ${touch ? 'taps' : 'clicks'}`;
    // Also at the end of the screen, where a page that gets longer could pull the document along.
    for (const end of [false, true]) {
      await office.locator('.page-frame').evaluate((node: any, end) => {
        if (!end) return node.scrollIntoView({ block: 'start' });
        const view = node.ownerDocument.defaultView;
        view.scrollTo(0, 1e6); view.scrollBy(0, Math.min(0, node.getBoundingClientRect().top));
      }, end);
      const before = await office.locator('.page').boundingBox(), where = await spot(office, 200, 100);
      if (!touch) await page.mouse.dblclick(...where);
      else { await page.touchscreen.tap(...where); await page.touchscreen.tap(...where); }
      expect(await office.locator('.page').boundingBox(), at).toEqual(before);
      // A hand that shakes lands a little further down, outside of the new box.
      if (touch) await page.touchscreen.tap(where[0], where[1] + 30); else { await page.mouse.click(...where); await page.mouse.click(where[0], where[1] + 30); }
      expect(await count(office), at).toBe(1);
      expect(await inView(office, '.last-box button'), at).toBe(true);
      await press(office, 'Delete box');
      expect(await count(office), at).toBe(0);
      expect(await office.locator('.page').boundingBox(), at).toEqual(before);
      await wait(600);
    }
    await page.close();
  }
});

check('what is needed for a box is in sight, on a wide screen and on a phone', async () => {
  for (const size of [{}, { width: 320, height: 640 }]) {
    const [page, office] = await placing(size);
    if (size.width) await office.locator('.page-frame').evaluate((node: any) => node.scrollIntoView({ block: 'center' }));
    for (const each of ['.placing-tools select', '.placing-tools .actions button', '.placing-tools .primary']) expect(await inView(office, each), each).toBe(true);
    // A new box can be seen at once, also when most of the document is out of sight.
    await office.evaluate("(() => { const box = document.querySelector('.page-frame').getBoundingClientRect(); scrollBy(0, box.top + box.height * .7); })()");
    await press(office, 'Add box to this page');
    expect(await inView(office, '.box.selected')).toBe(true);
    await press(office, 'Add box to this page');
    expect(await inView(office, '.box.selected')).toBe(true);
    await office.getByText(/overlaps/).waitFor({ state: 'hidden' });
    expect(await office.evaluate('document.documentElement.scrollWidth <= document.documentElement.clientWidth')).toBe(true);
    await page.close();
  }
});

check('the keyboard alone is enough, and the focus is never behind the bar', async () => {
  const [page, office] = await placing({ width: 320, height: 640 });
  // Also with larger letters, which make the bar higher, up to twice as large. Then it would cover most of the screen.
  // Other letters can break its buttons onto one more line, which the last but one stands for.
  for (const [size, name] of ['125%', '150%', '200%', 'higher', ''].flatMap(size => ['More', 'Zoom in', 'Add box to this page'].map(name => [size, name] as const))) {
    await office.evaluate(`scrollTo(0, 0); document.activeElement.blur(); document.documentElement.style.fontSize = '${size === 'higher' ? '' : size}'; document.querySelector('.last-box').style.minHeight = '${size === 'higher' ? '10rem' : ''}'`);
    await wait(100);
    await office.getByRole('button', { name, exact: true }).focus();
    expect(await office.evaluate("document.querySelector('.placing-tools').getBoundingClientRect().height <= innerHeight * 2 / 3 || getComputedStyle(document.querySelector('.placing-tools')).position === 'static'"), size).toBe(true);
    expect(await office.evaluate('(() => { const box = document.activeElement.getBoundingClientRect(); return document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2) === document.activeElement; })()'), name + ' ' + size).toBe(true);
  }
  await page.keyboard.press('Enter');
  expect(await office.getByLabel('Left (points)').evaluate((node: any) => node === node.ownerDocument.activeElement)).toBe(true);
  await page.keyboard.press('Control+a'); await page.keyboard.type('60'); await page.keyboard.press('Tab');
  await page.keyboard.press('Control+a'); await page.keyboard.type('90'); await page.keyboard.press('Tab');
  expect((await at(office)).slice(0, 2)).toEqual([60, 90]);
  await office.getByRole('button', { name: 'Save boxes' }).focus(); await page.keyboard.press('Enter');
  await office.getByText('Nothing has been sent yet').waitFor();
  await page.close();
});

check('the list says who signs, also for documents with the same title', async () => {
  const page = await b.software(), office = await b.screens(page);
  await b.draft(office, 'House rules', 'ada@example.com');
  await b.draft(office, 'House rules', 'bo@example.com');
  await press(office, 'Documents');
  const rows = office.getByRole('listitem').filter({ hasText: 'House rules' });
  await until(async () => await rows.count() === 2 || undefined);
  expect(await rows.nth(0).textContent()).toContain('Ada Signer (bo@example.com)');
  expect(await rows.nth(1).textContent()).toContain('Ada Signer (ada@example.com)');
  expect(await rows.nth(1).textContent()).toContain('0 of 1 signed');
  const described = await rows.nth(0).getByRole('button').evaluate((node: any) => node.ownerDocument.getElementById(node.getAttribute('aria-describedby')).textContent);
  expect(described).toBe('Ada Signer (bo@example.com)');
  await page.close();
});
