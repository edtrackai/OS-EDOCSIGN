import { writeFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, test } from 'vitest';
import type { Page } from 'playwright-core';
import { until } from '../../__tests__/integration-fixture.js';
import { SENDER_CONFIRMATION } from '../../contract/index.js';
import { logoCid } from '../../mail/index.js';
import { databaseUrl } from '../../store/__tests__/database.js';
import { officeBrowser } from './browser-fixture.js';

// The logo and the colour of the sender: they are there when they can be, and nothing ever waits for them or moves.
let b: Awaited<ReturnType<typeof officeBrowser>>;
beforeAll(async () => {
  if (!databaseUrl) return;
  b = await officeBrowser();
  const page = await b.software(); await b.screens(page); await page.close();
}, 60_000);
afterAll(async () => { await b?.close(); }, 30_000);
const check = (name: string, run: () => Promise<void>, expected?: RegExp) => test.skipIf(!databaseUrl)(name, async () => {
  b.state.problems.length = 0;
  try { await run(); expect(b.state.problems.filter(problem => !expected?.test(problem))).toEqual([]); } catch (error) { await b.failed('look-' + name.replace(/\W+/g, '-').slice(0, 40)); throw error; }
}, 90_000);

/** Draws a logo like those that companies have, on ground that can be seen through. */
async function draw(width: number, height: number, code: string) {
  const page = await b.browser.newPage();
  const url = await page.evaluate(`(() => { const canvas = document.createElement('canvas'); canvas.width = ${width}; canvas.height = ${height};
    const g = canvas.getContext('2d'); ${code}; return canvas.toDataURL('image/png'); })()`) as string;
  await page.close();
  return Buffer.from(url.split(',')[1]!, 'base64');
}
const wide = () => draw(600, 140, "g.fillStyle = '#0b5d4e'; g.beginPath(); g.arc(70, 70, 60, 0, 7); g.fill(); g.fillStyle = '#fff'; g.fillRect(45, 62, 50, 16); g.fillStyle = '#1d2a33'; g.font = 'bold 76px sans-serif'; g.fillText('Northgate', 155, 96)");
const square = () => draw(200, 200, "g.fillStyle = '#c2410c'; g.beginPath(); g.roundRect(0, 0, 200, 200, 36); g.fill(); g.fillStyle = '#fff'; g.font = 'bold 130px sans-serif'; g.fillText('H', 52, 146)");
const white = () => draw(480, 120, "g.fillStyle = '#fff'; g.font = 'bold 84px sans-serif'; g.fillText('Harbour', 8, 88)");

async function invite(name: string) {
  const document = await b.client.uploadPdf(Buffer.from(b.f.bytes), 'agreement.pdf'), email = name + '@example.com';
  const { id } = await b.client.createRequest({ documentId: document.id, title: 'Agreement', senderName: 'Example Ltd', senderConfirmation: { version: SENDER_CONFIRMATION.version, accepted: true, confirmedBy: 'S' },
    signers: [{ key: 'a', name: 'Ada Signer', email, order: 1 }], placement: { mode: 'signature_page' } } as never);
  return { id, link: await until(() => b.f.mailbox(email)) };
}
async function visit(link: string, { width = 390, dark = false, before }: { width?: number; dark?: boolean; before?: (page: Page) => Promise<unknown> } = {}) {
  const page = await b.browser.newPage({ viewport: { width, height: 800 }, colorScheme: dark ? 'dark' : 'light' });
  page.setDefaultTimeout(8_000);
  page.on('pageerror', error => b.state.problems.push('error: ' + error.message));
  // A rule of the page that stops a picture or a style is written here.
  page.on('console', message => { if (message.type() === 'error') b.state.problems.push(message.text()); });
  await before?.(page);
  await page.goto(link);
  return page;
}
const ready = (page: Page) => page.locator('.reading p[role=status]').first().filter({ hasText: /^Page \d+ of \d+\. / }).waitFor();
const shown = (page: Page) => page.locator('.logo img').waitFor();
async function sign(page: Page) {
  const step = () => page.locator('#next-step').textContent();
  for (let n = 0; n < 9 && (await step())!.startsWith('Read'); n++) { const before = await step(); await page.getByRole('button', { name: 'Next', exact: true }).click(); await until(async () => await step() !== before || undefined); }
  await page.getByRole('textbox', { name: 'Your name' }).fill('Ada Signer');
  await page.getByRole('checkbox', { name: /^I confirm that I am/ }).check();
  await page.getByRole('button', { name: 'Sign document' }).click();
}
/** The name stands next to the logo, whatever else the page says at the moment. */
const named = async (page: Page) => { expect(await page.locator('#from p').textContent()).toBe('Example Ltd'); expect(await page.locator('#from p').isVisible()).toBe(true); };
const shot = (page: Page, name: string) => b.shot(page, 'look-' + name);
const styles = (page: Page, what: string, name: string) => page.evaluate(`getComputedStyle(document.querySelector(${JSON.stringify(what)}))[${JSON.stringify(name)}]`);

check('shows the logo next to the sender and the colour on the button, from opening to the finished files', async () => {
  await b.client.saveLogo(await wide()); await b.client.saveLook('#0b5d4e');
  const { id, link } = await invite('all');
  // Also when the document cannot be opened at the moment.
  const faulty = await visit(link, { before: page => page.route('**/link/sign/' + id, route => route.fulfill({ status: 503, body: '{}' })) });
  await faulty.getByRole('heading', { name: 'Document unavailable' }).waitFor(); await shown(faulty); await named(faulty);
  await faulty.close();
  const page = await visit(link);
  await ready(page); await shown(page);
  await named(page);
  expect(await page.locator('.logo img').getAttribute('alt')).toBe('');
  expect(await styles(page, 'button.primary:enabled:not([aria-disabled=true])', 'backgroundColor')).toBe('rgb(11, 93, 78)');
  expect(await styles(page, 'button.primary:enabled:not([aria-disabled=true])', 'color')).toBe('rgb(255, 255, 255)');
  expect(await page.evaluate('document.documentElement.scrollWidth <= innerWidth')).toBe(true);
  await sign(page);
  // Not the heading "Your signature", which is there before anything is sent: the reload would stop the sending.
  await page.getByRole('heading', { name: /^(Signature recorded|Document completed)$/ }).waitFor();
  expect(await page.locator('.logo img').count()).toBe(1); await named(page);
  await page.reload();
  await page.getByRole('heading', { name: /^(Signature recorded|Document completed)$/ }).waitFor(); await shown(page); await named(page); await shot(page, 'outcome-390');
  await until(async () => (await b.client.getRequest(id)).status === 'completed' || undefined);
  const files = await visit(await until(() => b.f.mail.find(mail => mail.to.email === 'all@example.com' && mail.text.includes('/files/'))?.text.match(/http:\S+\/files\/\S+/)?.[0]));
  await files.getByRole('heading', { name: 'Signed document (PDF)' }).waitFor(); await shown(files); await named(files); await shot(files, 'files-390');
  const draft = await b.client.createRequest({ documentId: (await b.client.getRequest(id)).documentId, title: 'Draft', senderName: 'Example Ltd', senderConfirmation: { version: SENDER_CONFIRMATION.version, accepted: true, confirmedBy: 'S' }, send: false,
    signers: [{ key: 'a', name: 'Ada Signer', email: 'draft@example.com', order: 1 }] });
  const place = await visit((await b.client.createPlacementSession(draft.id)).url, { width: 1280 });
  await shown(place); await named(place); await place.getByRole('button', { name: /^Save/ }).first().waitFor(); await shot(place, 'place-1280');
  await page.close(); await files.close(); await place.close();
}, /503/);

for (const [what, answer] of [['never comes', 'hang'], ['fails', 'fail'], ['is not a picture', 'text']] as const)
  check(`somebody signs to the end when the logo ${what}, and nothing moves`, async () => {
    await b.client.saveLogo(await square()); await b.client.saveLook('#ffd400');
    const { id, link } = await invite('logo-' + answer);
    let asked = 0;
    const page = await visit(link, { before: page => page.route('**/logo', route => { asked++; return answer === 'hang' ? undefined : answer === 'fail' ? route.fulfill({ status: 503, body: '{}' }) : route.fulfill({ contentType: 'image/png', body: 'no picture' }); }) });
    await ready(page);
    expect(asked).toBe(1);
    expect(await page.locator('.logo').evaluate(node => (node as unknown as { clientHeight: number }).clientHeight)).toBe(44);
    expect(await page.locator('.logo img').count()).toBe(0);
    // Black letters on yellow.
    expect(await styles(page, 'button.primary:enabled:not([aria-disabled=true])', 'color')).toBe('rgb(0, 0, 0)');
    await sign(page);
    await until(async () => (await b.client.getRequest(id)).status === 'completed' || undefined);
    await page.close();
  }, /503/);

check('a late logo moves nothing', async () => {
  await b.client.saveLogo(await wide());
  const { link } = await invite('late');
  let release = () => {};
  const held = new Promise<void>(resolve => { release = resolve; });
  const page = await visit(link, { before: page => page.route('**/logo', async route => { await held; await route.continue(); }) });
  await ready(page);
  const places = () => page.evaluate("JSON.stringify([...document.querySelectorAll('h1, #status, .logo, .reading, .steps, button, input')].map(node => { const { x, y, width, height } = node.getBoundingClientRect(); return [node.id || node.className || node.textContent, x, y, width, height].join(); }))");
  const before = await places();
  release(); await shown(page);
  expect(await places()).toBe(before);
  await page.close();
});

check('an account without a look has pages as before', async () => {
  await b.client.deleteLogo(); await b.client.saveLook(null);
  const { link } = await invite('plain');
  let asked = 0;
  const page = await visit(link, { before: page => page.route('**/logo', route => { asked++; return route.continue(); }) });
  await ready(page);
  expect([asked, await page.locator('.logo').count(), await page.evaluate("document.documentElement.getAttribute('style')")]).toEqual([0, 0, null]);
  expect(await styles(page, 'button.primary:enabled:not([aria-disabled=true])', 'backgroundColor')).toBe('rgb(23, 74, 128)');
  await page.close();
});

check('a name without spaces beside the logo makes no email wider than a phone, and our sentence stays at the top', async () => {
  await b.client.saveLogo(await wide());
  const document = await b.client.uploadPdf(b.pdf.buffer, 'agreement.pdf'), name = 'W'.repeat(200);
  await b.client.createRequest({ documentId: document.id, title: name, senderName: name, message: 'x\n'.repeat(900), signers: [{ key: 'a', name: 'W'.repeat(40), email: 'limits@example.com', order: 1 }], senderConfirmation: { version: SENDER_CONFIRMATION.version, accepted: true, confirmedBy: 'S' } } as never);
  const mail = await until(() => b.f.mail.find(each => each.to.email === 'limits@example.com')), letter = await b.browser.newPage({ viewport: { width: 320, height: 500 } });
  await letter.setContent('<!doctype html>' + mail.html.replace('cid:' + logoCid(mail.messageId), 'data:image/png;base64,' + Buffer.from(mail.logo!).toString('base64')));
  const bottom = (await letter.getByText('It has not checked the name of the sender.').boundingBox())!;
  expect([await letter.evaluate('document.documentElement.scrollWidth'), bottom.y + bottom.height < 80]).toEqual([320, true]);
  await letter.close();
});

check('no email is wider than a phone, with a look and without', async () => {
  for (const [name, dressed] of [['narrow-plain', false], ['narrow-look', true]] as const) {
    if (dressed) { await b.client.saveLogo(await wide()); await b.client.saveLook('#0b5d4e'); } else { await b.client.deleteLogo(); await b.client.saveLook(null); }
    const { link } = await invite(name), page = await visit(link);
    await ready(page); await sign(page);
    const mine = () => b.f.mail.filter(each => each.to.email === name + '@example.com');
    await until(() => mine().some(each => each.text.includes('/files/')) || undefined);
    await page.close();
    for (const mail of mine()) {
      expect(Boolean(mail.logo)).toBe(dressed);
      const letter = await b.browser.newPage({ viewport: { width: 390, height: 500 } });
      await letter.setContent('<!doctype html><meta name="viewport" content="width=device-width">' + mail.html.replace('cid:' + logoCid(mail.messageId), 'data:image/png;base64,' + Buffer.from(mail.logo ?? []).toString('base64')));
      const [needed, there] = await letter.evaluate('[document.documentElement.scrollWidth, document.documentElement.clientWidth]') as [number, number];
      expect(needed, mail.subject).toBeLessThanOrEqual(there);
      await shot(letter, `email-${name}-${mail.text.includes('/files/') ? 'files' : 'sign'}`);
      await letter.close();
    }
  }
});

/** The contrast that people really see: of the strongest colour in the letters of a button against its ground, both taken from a picture. */
async function seenContrast(page: Page, name: string) {
  const picture = (await page.getByRole('button', { name, exact: true }).first().screenshot({ caret: 'initial' })).toString('base64'), reader = await b.browser.newPage();
  const result = await reader.evaluate(`(async () => {
    const image = new Image(); image.src = 'data:image/png;base64,${picture}'; await image.decode();
    const canvas = document.createElement('canvas'); canvas.width = image.width; canvas.height = image.height;
    const g = canvas.getContext('2d'); g.drawImage(image, 0, 0);
    // Without the border and the round corners.
    const edge = 8, { data } = g.getImageData(edge, edge, image.width - 2 * edge, image.height - 2 * edge);
    const light = at => [0.2126, 0.7152, 0.0722].reduce((sum, part, i) => { const v = data[at + i] / 255; return sum + part * (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4); }, 0);
    const ground = light(0); let best = 1;
    for (let at = 0; at < data.length; at += 4) { const own = light(at); best = Math.max(best, (Math.max(own, ground) + 0.05) / (Math.min(own, ground) + 0.05)); }
    return best;
  })()`) as number;
  await reader.close();
  return result;
}
check('letters can be read on the picture itself, in hard colours, light and dark', async () => {
  await b.client.deleteLogo();
  const { link } = await invite('contrast'), seen: Record<string, number> = {};
  for (const colour of ['#0b5d4e', '#c2410c', '#ffffff', '#0000ff', '#767676']) {
    await b.client.saveLook(colour);
    for (const dark of [false, true]) {
      const page = await visit(link, { dark });
      await ready(page);
      for (const name of ['More', 'Make text readable', 'Next']) seen[[colour, dark ? 'dark' : 'light', name].join(' ')] = Math.round(await seenContrast(page, name) * 100) / 100;
      // The same buttons while they are not ready yet.
      await page.evaluate("document.querySelectorAll('button').forEach((button, i) => i % 2 ? button.disabled = true : button.setAttribute('aria-disabled', 'true'))");
      for (const name of ['More', 'Next']) seen[[colour, dark ? 'dark' : 'light', name, 'not ready'].join(' ')] = Math.round(await seenContrast(page, name) * 100) / 100;
      if (colour === '#c2410c') await shot(page, 'not-ready-' + (dark ? 'dark' : 'light'));
      await page.close();
    }
  }
  if (process.env.OFFICE_SCREENSHOTS) writeFileSync(process.env.OFFICE_SCREENSHOTS + '/look-contrast.json', JSON.stringify(seen, null, 1));
  expect(Object.entries(seen).filter(([name, value]) => value < (name.endsWith('Next') ? 4.5 : 7))).toEqual([]);
  // Taking a picture in WebKit adds a style, which the page refuses. The other tests here notice a style of our own.
}, /^Refused to apply a stylesheet/);

check('shows both in the office screens', async () => {
  for (const [name, logo, colour] of [['wide', wide, '#0b5d4e'], ['square', square, '#c2410c'], ['white', white, '#ffd400']] as const) {
    await b.client.saveLogo(await logo()); await b.client.saveLook(colour);
    const page = await b.software({ width: name === 'square' ? 390 : 1280 }), frame = await b.screens(page);
    await frame.locator('#who .logo img').waitFor();
    expect(await frame.locator('#who').textContent()).toContain('Example Ltd');
    await b.shot(page, 'look-office-' + name);
    await page.close();
    // Every picture that somebody has to look at, when they are asked for.
    if (!process.env.OFFICE_SCREENSHOTS) continue;
    const { link } = await invite('shot-' + name), mail = b.f.mail.find(each => each.to.email === `shot-${name}@example.com`)!;
    for (const dark of [false, true]) {
      const letter = await b.browser.newPage({ viewport: { width: 390, height: 360 }, colorScheme: dark ? 'dark' : 'light' });
      await letter.setContent('<meta name="color-scheme" content="light dark">' + mail.html.replace('cid:' + logoCid(mail.messageId), 'data:image/png;base64,' + Buffer.from(mail.logo!).toString('base64')));
      await shot(letter, `email-${name}-${dark ? 'dark' : 'light'}`); await letter.close();
    }
    for (const width of [360, 390, 1280]) for (const dark of [false, true]) {
      const signing = await visit(link, { width, dark });
      await ready(signing); await shown(signing);
      await signing.screenshot({ path: `${process.env.OFFICE_SCREENSHOTS}/look-${name}-${width}-${dark ? 'dark' : 'light'}.png` });
      if (width === 390) { await signing.getByRole('textbox', { name: 'Your name' }).fill('Ada Signer'); await signing.getByRole('checkbox', { name: /^I confirm that I am/ }).check(); await signing.screenshot({ path: `${process.env.OFFICE_SCREENSHOTS}/look-${name}-${width}-${dark ? 'dark' : 'light'}-end.png` }); }
      await signing.close();
    }
  }
});
