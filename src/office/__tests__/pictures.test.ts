import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { afterAll, beforeAll, expect, test } from 'vitest';
import type { Frame, Page } from 'playwright-core';
import { until } from '../../__tests__/integration-fixture.js';
import { OFFICE_ROUTES, SENDER_CONFIRMATION, type OfficeRequest, type OfficeRouteName } from '../../contract/index.js';
import { databaseUrl } from '../../store/__tests__/database.js';
import { createClient, signFromLink } from '../../../examples/outside-client/client.mjs';
import { officeBrowser } from './browser-fixture.js';

// Makes the pictures of the README again, from the real service with invented people: PICTURES=docs/pictures. Nothing runs without it.
const folder = process.env.PICTURES, wanted = Boolean(folder && databaseUrl);
const colour = '#0f5c56';
const ann = { id: 'hannah', name: 'Hannah Cole', email: 'hannah@example.com' }, marcus = { id: 'marcus', name: 'Marcus Webb', email: 'marcus@example.com' };
const tenant = { key: 'tenant', name: 'Olivia Hart', email: 'olivia@example.com', order: 1 }, landlord = { key: 'landlord', name: 'Daniel Reyes', email: 'daniel@example.com', order: 2 };
let b: Awaited<ReturnType<typeof officeBrowser>>;
beforeAll(async () => {
  if (!wanted) return;
  mkdirSync(folder!, { recursive: true });
  b = await officeBrowser();
  await createClient({ baseUrl: b.f.config.baseUrl, apiKey: b.apiKey }).saveAccount('customer-1', 'Northfield Lettings');
  await b.client.saveLogo(await logo()); await b.client.saveLook(colour);
}, 60_000);
afterAll(async () => { await b?.close(); }, 30_000);
const picture = (name: string, run: () => Promise<void>) => test.skipIf(!wanted)(name, async () => {
  b.state.problems.length = 0;
  try { await run(); } catch (error) { for (const [n, page] of b.browser.contexts().flatMap(each => each.pages()).entries()) await page.screenshot({ path: `dist/picture-failed-${n}.png` }); console.error(b.state.problems); throw error; }
  expect(b.state.problems).toEqual([]);
}, 120_000);

/** A picture that is drawn on the spot, so that no file of somebody else is needed. */
async function draw(width: number, height: number, code: string) {
  const page = await b.browser.newPage();
  const url = await page.evaluate(`(() => { const canvas = document.createElement('canvas'); canvas.width = ${width}; canvas.height = ${height}; const g = canvas.getContext('2d'); ${code}; return canvas.toDataURL('image/png'); })()`) as string;
  await page.close();
  return url.split(',')[1]!;
}
const logo = async () => Buffer.from(await draw(560, 140, `g.fillStyle = '${colour}'; g.beginPath(); g.moveTo(14, 66); g.lineTo(70, 14); g.lineTo(126, 66); g.lineTo(126, 126); g.lineTo(14, 126); g.fill();
  g.strokeStyle = '#fff'; g.lineWidth = 13; g.beginPath(); g.moveTo(48, 108); g.lineTo(48, 62); g.lineTo(92, 108); g.lineTo(92, 62); g.stroke();
  g.fillStyle = '#1d2a33'; g.font = '600 78px "Segoe UI", sans-serif'; g.fillText('Northfield', 152, 98, 400)`), 'base64');
/** The lines of a pen that belong to nobody. */
const penned = () => draw(600, 150, `g.strokeStyle = '#14233a'; g.lineWidth = 5; g.lineCap = g.lineJoin = 'round';
  g.stroke(new Path2D('M85 40 C45 30 20 75 32 105 C46 135 98 110 102 70 C104 42 78 32 70 52 C64 78 108 84 128 66 M150 22 C140 60 132 95 138 108 C146 118 160 96 166 84 M178 82 C174 98 174 108 182 108 C192 108 200 92 204 82 M181 60 L183 62 M206 78 C212 96 216 106 222 106 C234 100 240 84 242 74 M254 82 C250 98 250 108 258 108 C264 108 268 102 272 96 M257 60 L259 62 M296 82 C280 76 268 98 278 108 C292 110 300 92 302 82 C298 98 300 110 312 106 M352 24 C346 58 338 92 334 116 M408 22 C402 56 392 92 392 116 M324 74 C352 66 392 66 424 62 M446 82 C430 76 418 98 428 108 C442 110 450 92 452 82 C448 98 450 110 462 106 C472 98 478 86 482 80 C482 90 480 100 480 108 C486 90 496 78 510 82 M540 34 C530 64 522 92 530 106 C540 112 556 100 572 88 M512 64 C530 60 550 60 562 58'))`);

/** A short agreement in invented words. It is no example for a real one. */
async function agreement() {
  const pdf = await PDFDocument.create(), page = pdf.addPage([595, 842]);
  const plain = await pdf.embedFont(StandardFonts.Helvetica), bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const ink = rgb(0.13, 0.16, 0.2), soft = rgb(0.4, 0.45, 0.5), line = rgb(0.72, 0.76, 0.8);
  const say = (text: string, x: number, top: number, size = 10.5, font = plain, color = ink) => page.drawText(text, { x, y: 842 - top, size, font, color });
  const rule = (x: number, top: number, width: number) => page.drawLine({ start: { x, y: 842 - top }, end: { x: x + width, y: 842 - top }, thickness: 0.7, color: line });
  say('Northfield Lettings', 56, 56, 10, bold, rgb(0.06, 0.36, 0.34));
  say('Tenancy agreement', 56, 92, 22, bold);
  rule(56, 108, 483);
  for (const [index, [name, value]] of ([['Home', '12 Orchard Lane, Northfield'], ['Landlord', landlord.name], ['Tenant', tenant.name], ['First day', '1 February 2027'], ['Rent each month', '£950.00']] as const).entries()) {
    say(name, 56, 134 + index * 20, 10.5, plain, soft); say(value, 170, 134 + index * 20, 10.5, bold);
  }
  const parts = [['1. The home', 'The landlord lets the home to the tenant from the first day shown above.', 'The tenant gets two sets of keys on that day.'],
    ['2. Rent', 'The rent is paid on the first day of each month by bank transfer.'],
    ['3. Care of the home', 'The tenant keeps the home clean and reports repairs soon.', 'The landlord keeps the building, the heating and the water supply in order.']];
  let top = 250;
  for (const [heading, ...lines] of parts) { say(heading!, 56, top, 11.5, bold); top += 18; for (const each of lines) { say(each, 56, top); top += 16; } top += 12; }
  say('Signatures', 56, 452, 11.5, bold);
  for (const [x, who] of [[56, 'Tenant'], [310, 'Landlord']] as const) { rule(x, 530, 229); say(who, x, 546, 9, plain, soft); rule(x, 584, 229); say('Date', x, 600, 9, plain, soft); }
  return Buffer.from(await pdf.save());
}
const boxes = { mode: 'fields', fields: [
  { signer: 'tenant', type: 'signature', page: 1, x: 56, y: 470, width: 220, height: 56 }, { signer: 'tenant', type: 'date', page: 1, x: 56, y: 556, width: 130, height: 24 },
  { signer: 'landlord', type: 'signature', page: 1, x: 310, y: 470, width: 220, height: 56 }, { signer: 'landlord', type: 'date', page: 1, x: 310, y: 556, width: 130, height: 24 }] };

/** WebP is small and sharp. Chrome makes it from its own picture, so nothing has to be installed for it. */
async function save(page: Page, name: string, phone = false) {
  await page.mouse.move(0, 0);
  const png = (await page.screenshot({ animations: 'disabled' })).toString('base64'), maker = await b.browser.newPage();
  const made = (quality: number) => maker.evaluate(`(async () => { const image = new Image(); image.src = 'data:image/png;base64,${png}'; await image.decode();
    const canvas = document.createElement('canvas'); canvas.width = image.width; canvas.height = image.height; const g = canvas.getContext('2d');
    // Round corners and a thin line, so that a phone has an edge on a white page and on a black one.
    if (${phone}) { g.beginPath(); g.roundRect(2, 2, image.width - 4, image.height - 4, 40); g.save(); g.clip(); }
    g.drawImage(image, 0, 0); if (${phone}) { g.restore(); g.strokeStyle = '#8b96a1'; g.lineWidth = 4; g.stroke(); }
    return canvas.toDataURL('image/webp', ${quality}).split(',')[1]; })()`) as Promise<string>;
  let bytes = Buffer.alloc(0);
  for (const quality of [0.92, 0.85, 0.78, 0.7]) { bytes = Buffer.from(await made(quality), 'base64'); if (bytes.length < 150_000) break; }
  await maker.close();
  expect(bytes.length, name).toBeLessThan(150_000);
  writeFileSync(join(folder!, name + '.webp'), bytes);
}
async function open(width: number, height: number, phone = false) {
  const page = await b.browser.newPage({ viewport: { width, height }, deviceScaleFactor: 2, locale: 'en-GB', timezoneId: 'Europe/London', colorScheme: 'light', isMobile: phone, hasTouch: phone });
  page.setDefaultTimeout(10_000);
  page.on('pageerror', error => b.state.problems.push('error: ' + error.message));
  page.on('console', message => { if (message.type() === 'error') b.state.problems.push(message.text()); });
  return page;
}
/** The example of docs/connect.md with the name and the menu of an invented company. */
async function software(person: typeof ann, height: number, role?: 'manager', before?: (page: Page) => Promise<unknown>) {
  b.state.user = { person, ...(role && { role }), customer: { id: 'customer-1', name: 'Northfield Lettings' } } as never;
  const page = await open(1280, height), at = `http://localhost:${b.port}/`;
  await before?.(page);
  await page.goto(at);
  // Changed in the page itself: Chrome refuses the frame in a page that did not come from this computer.
  await page.evaluate(`(() => {
    document.querySelector('nav strong').textContent = 'Your software'; document.querySelector('#record').textContent = 'Properties';
    const add = (name, before) => { const made = document.createElement('button'); made.textContent = name; document.querySelector('nav').insertBefore(made, before); };
    add('Tenants', document.querySelector('#signing')); add('Accounts', null); add('Settings', null);
    const sheet = new CSSStyleSheet();
    sheet.replaceSync('#main { height: 100vh; } nav strong { padding: .4rem .6rem 1rem; } @media (prefers-color-scheme: dark) { nav { background: #0d1318; } body { background: #14191e; } }');
    document.adoptedStyleSheets = [sheet];
  })()`);
  await page.getByRole('button', { name: 'Documents to sign' }).click();
  return { page, frame: await b.screens(page) };
}
/** A page of the document is drawn again in parts after scrolling, and nothing says when it is done. */
const settled = (page: Page) => page.waitForTimeout(1_000);
const press = (on: Frame | Page, name: string) => on.getByRole('button', { name, exact: true }).click();
const ready = (on: Frame | Page) => on.getByText(/^Page 1 of 1\. /).waitFor();

/** What a person does in the office screens, without the screens. */
async function office(person: typeof ann) {
  const { url } = await b.client.createOfficeLink(person), base = b.f.config.baseUrl;
  const call = async (name: OfficeRouteName, token: string, body?: unknown, requestId = '') => {
    const route = OFFICE_ROUTES[name], pdf = body instanceof Uint8Array;
    const answer = await fetch(base + route.path.replace(':requestId', requestId), { method: route.method, body: pdf ? Buffer.from(body) : body ? JSON.stringify(body) : undefined,
      headers: { 'content-type': pdf ? 'application/pdf' : 'application/json', 'idempotency-key': randomUUID(), ...(token && { authorization: 'Bearer ' + token }) } });
    if (!answer.ok) throw new Error(name + ' ' + await answer.text());
    return answer.json();
  };
  const { token } = await call('startOffice', '', { code: new URLSearchParams(new URL(url).hash.slice(1)).get('c') }) as { token: string };
  return {
    async draft(title: string, signers: typeof tenant[], placement: unknown = { mode: 'signature_page' }) {
      const { id: documentId } = await call('uploadOfficeDocument', token, await agreement()) as { id: string };
      const made = await call('createOfficeDraft', token, { documentId, title, senderName: 'Northfield Lettings', signers, remindEveryDays: 3 }) as OfficeRequest;
      await call('saveOfficePlacement', token, { revision: made.placementRevision, placement }, made.id);
      return call('getOfficeRequest', token, undefined, made.id) as Promise<OfficeRequest>;
    },
    send: (made: OfficeRequest) => call('sendOfficeRequest', token, { documentSha256: made.hashes.presented, placementRevision: made.placementRevision, confirmation: { version: SENDER_CONFIRMATION.version, accepted: true } }, made.id),
    cancel: (made: OfficeRequest, reason: string) => call('voidOfficeRequest', token, { reason }, made.id),
  };
}
const invitation = (email: string) => until(() => b.f.mailbox(email));

picture('the boxes on a document, inside other software', async () => {
  const { page, frame } = await software(ann, 900);
  await press(frame, 'New document');
  await frame.getByLabel('PDF file, up to 20 MB').setInputFiles({ name: 'Tenancy agreement.pdf', mimeType: 'application/pdf', buffer: await agreement() });
  await b.fill(frame, [tenant.name, tenant.email]);
  await press(frame, 'Add another person');
  await b.fill(frame, [landlord.name, landlord.email], 2);
  await press(frame, 'Next: where they sign');
  await press(frame, 'Put boxes on the document');
  await ready(frame);
  for (const { signer, type, x, y, width, height } of boxes.fields) {
    const add = frame.getByRole('button', { name: 'Add box to this page' });
    await until(async () => await add.isEnabled() || undefined);
    await frame.getByLabel('Signer').and(frame.locator('select')).selectOption({ label: signer === 'tenant' ? tenant.name : landlord.name });
    await frame.getByLabel('Box type').selectOption({ label: type === 'signature' ? 'Signature' : 'Date of signing, printed for them' });
    await add.click();
    for (const [name, value] of [['Width', width], ['Height', height], ['Left', x], ['Top', y]] as const) { await frame.getByLabel(name + ' (points)').fill(String(value)); await frame.getByLabel(name + ' (points)').press('Tab'); }
  }
  await frame.getByLabel('Choose a box to edit').selectOption({ index: 1 });
  await frame.evaluate("document.activeElement.blur(); scrollTo(0, 0); const paper = document.querySelector('.page-frame'); paper.scrollTop = 340 / 595 * paper.scrollWidth");
  await settled(page);
  await save(page, 'office-boxes');
  await page.emulateMedia({ colorScheme: 'dark' });
  await settled(page);
  await save(page, 'office-boxes-dark');
  await page.close();
});

picture('the page for signing on a phone', async () => {
  const hannah = await office(ann);
  await hannah.send(await hannah.draft('Tenancy agreement', [tenant, landlord], boxes));
  const page = await open(390, 844, true);
  await page.goto(await invitation(tenant.email));
  await ready(page); await page.locator('.logo img').waitFor();
  await settled(page);
  await save(page, 'signing-phone', true);
  await page.emulateMedia({ colorScheme: 'dark' });
  await settled(page);
  await save(page, 'signing-phone-dark', true);
  await page.close();
});

picture('the signed document and its certificate', async () => {
  const hannah = await office(ann), one = { ...tenant, email: 'olivia.hart@example.com' }, two = { ...landlord, email: 'daniel.reyes@example.com' };
  const { id } = await hannah.draft('Tenancy agreement', [one, two], boxes).then(async made => { await hannah.send(made); return made; });
  await signFromLink(await invitation(one.email), { method: 'drawn', imagePng: 'data:image/png;base64,' + await penned() });
  await signFromLink(await invitation(two.email));
  await until(async () => (await b.client.getRequest(id)).status === 'completed' || undefined);
  const page = await open(1280, 860), at = 'http://pictures.example/', library = dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
  const files: Record<string, Buffer> = {};
  for (const name of ['sealed', 'certificate'] as const) files[name] = Buffer.from(await b.client.download(id, name));
  await page.route(at + '**', route => {
    const path = new URL(route.request().url()).pathname.slice(1);
    if (!path) return route.fulfill({ contentType: 'text/html', body: '<!doctype html><style>body { margin: 0; height: 100vh; overflow: hidden; background: #e4e9ee; display: flex; justify-content: center; gap: 48px; padding-top: 48px; box-sizing: border-box; } canvas { width: 540px; height: 764px; background: #fff; box-shadow: 0 2px 14px #0003; }</style>' });
    return files[path] ? route.fulfill({ contentType: 'application/pdf', body: files[path] }) : route.fulfill({ contentType: path.endsWith('js') ? 'text/javascript' : 'application/octet-stream', body: readFileSync(join(library, path)) });
  });
  await page.goto(at);
  await page.evaluate(`(async () => {
    const at = '/build/', pdf = await import(at + 'pdf.mjs'); pdf.GlobalWorkerOptions.workerSrc = at + 'pdf.worker.mjs';
    for (const name of ['sealed', 'certificate']) {
      const sheet = await (await pdf.getDocument({ url: '/' + name, standardFontDataUrl: '/standard_fonts/' }).promise).getPage(1), viewport = sheet.getViewport({ scale: 1080 / 595 });
      const canvas = document.createElement('canvas'); canvas.width = viewport.width; canvas.height = viewport.height; document.body.append(canvas);
      await sheet.render({ canvas, viewport }).promise;
    }
  })()`);
  await save(page, 'signed-files');
  await page.close();
});

picture('the list of documents', async () => {
  const hannah = await office(ann), boss = await office(marcus), people = (name: string, count = 2) => [
    { key: 'one', name: 'Olivia Hart', email: name + '-1@example.com', order: 1 }, { key: 'two', name: 'Daniel Reyes', email: name + '-2@example.com', order: 1 }].slice(0, count);
  const sent = async (by: typeof hannah, title: string, name: string, count: number, signed = 0) => {
    const made = await by.draft(title, people(name, count)); await by.send(made);
    for (let n = 1; n <= signed; n++) await signFromLink(await invitation(`${name}-${n}@example.com`));
    if (signed === count) await until(async () => (await b.client.getRequest(made.id)).status === 'completed' || undefined);
    return made;
  };
  // The oldest first. Every title is a document that such a company could have.
  await boss.cancel(await sent(boss, 'Parking permit, 3 Station Road', 'parking', 1), 'Not needed any more');
  await sent(boss, 'Management agreement, 21 Park View', 'management', 2, 2);
  await sent(hannah, 'Tenancy agreement, 5 Church Walk', 'tenancy', 2, 1);
  await sent(hannah, 'Guarantor agreement, 5 Church Walk', 'guarantor', 1);
  await boss.draft('Tenancy agreement, 12 Orchard Lane', people('orchard'));
  const { page, frame } = await software(marcus, 820, 'manager', page => page.route('**/office/requests?*', async route => {
    // All were made a moment ago. They get the times that a week of work would give them.
    const answer = await route.fetch(), list = await answer.json() as { data: { sentAt: string | null; createdAt: string }[] };
    // The documents of the other pictures stay out.
    list.data = list.data.slice(0, 5);
    for (const [index, each] of list.data.entries()) {
      const at = new Date(Date.parse(each.createdAt) - index * 86_400_000); at.setUTCHours(9 + index * 5 % 8, 7 + index * 23 % 50);
      each.createdAt = at.toISOString(); if (each.sentAt) each.sentAt = each.createdAt;
    }
    await route.fulfill({ response: answer, json: list });
  }));
  await frame.getByText('12 Orchard Lane').waitFor();
  await frame.evaluate('document.activeElement.blur()');
  await save(page, 'office-documents');
  await page.close();
});
