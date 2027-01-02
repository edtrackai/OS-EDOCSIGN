import { randomBytes } from 'node:crypto';
import { PDFDocument } from 'pdf-lib';
import { request as httpRequest, type ClientRequest } from 'node:http';
import type { Frame } from 'playwright-core';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { OFFICE_ROUTES } from '../../contract/index.js';
import { databaseUrl } from '../../store/__tests__/database.js';
import { until } from '../../__tests__/integration-fixture.js';
import { officeBrowser } from './browser-fixture.js';

// Changing a document before it is sent: the right PDF, the right boxes, and nothing already sent is touched.
let b: Awaited<ReturnType<typeof officeBrowser>>;
beforeAll(async () => { if (databaseUrl) b = await officeBrowser(); }, 60_000);
afterAll(async () => { await b?.close(); }, 30_000);
const check = (name: string, run: () => Promise<void>) => test.skipIf(!databaseUrl)(name, async () => {
  try { await run(); } catch (error) { await b.failed(name.replace(/\W+/g, '-').slice(0, 40)); throw error; }
}, 50_000);
const next = (office: Frame) => office.getByRole('button', { name: 'Next: where they sign' }).click();
const open = async (office: Frame, title: string) => {
  await office.getByRole('button', { name: 'Documents', exact: true }).click();
  await office.getByRole('button', { name: title, exact: true }).first().click();
  await office.getByRole('heading', { name: 'Check and send' }).waitFor();
};
const send = async (office: Frame) => {
  // The screen still moves a little until the page is drawn sharply.
  await office.getByText(/^Page 1 of \d+\. \d+ unread/).first().waitFor();
  await office.getByRole('checkbox').check();
  await office.getByRole('button', { name: 'Send to Ada Signer' }).click();
};
const mailTo = (email: string) => b.f.mail.filter(mail => mail.to.email === email).length;
const titled = async (title: string) => (await b.client.listRequests()).data.filter(request => request.title === title);

check('an old window can neither replace nor delete a document that was sent', async () => {
  const one = await b.screens(await b.software()), two = await b.screens(await b.software()), three = await b.screens(await b.software());
  const request = await b.draft(one, 'Two windows', 'windows@example.com');
  await one.getByRole('button', { name: 'Change the details' }).click();
  await one.getByLabel('Title').fill('Changed too late');
  await open(three, 'Two windows');
  await open(two, 'Two windows');
  await send(two);
  await two.getByText('Sent. Each person').waitFor();
  await next(one);
  await one.getByText('so your changes were not used').waitFor();
  await one.getByText('Status: Waiting for signatures').waitFor();
  await three.getByRole('button', { name: 'Delete this draft' }).click();
  await three.getByRole('button', { name: 'Yes, delete it' }).click();
  await three.getByText('so nothing was changed now').waitFor();
  await until(() => mailTo('windows@example.com') || undefined);
  expect((await b.client.getRequest(request.id)).status).toBe('in_progress');
  expect(await titled('Changed too late')).toEqual([]);
  expect(mailTo('windows@example.com')).toBe(1);
});

check('the draft cannot be changed or deleted while it is being sent', async () => {
  const page = await b.software(), office = await b.screens(page);
  await b.draft(office, 'Being sent', 'sending@example.com');
  let free = () => {}; const gate = new Promise<void>(resolve => { free = resolve; });
  await page.route(/\/send$/, async route => { await gate; await route.continue(); });
  await send(office);
  await office.getByText('Sending…').waitFor();
  // A second press must not open them again.
  await office.getByRole('button', { name: 'Send to Ada Signer' }).click();
  const locked = (name: string) => office.getByRole('button', { name, includeHidden: true }).evaluate((node: any) => Boolean(node.closest('[inert]')));
  expect([await locked('Change the details'), await locked('Delete this draft')]).toEqual([true, true]);
  free();
  await office.getByText('Sent. Each person').waitFor();
});

check('leaving during an upload makes nothing, and the next file is the one that is used', async () => {
  const page = await b.software(), office = await b.screens(page);
  const long = await PDFDocument.create(); long.addPage(); long.addPage();
  let uploads = 0, free = () => {}; const gate = new Promise<void>(resolve => { free = resolve; });
  await page.route(/\/office\/documents/, async route => { if (++uploads === 1) await gate; await route.continue().catch(() => {}); });
  await office.getByRole('button', { name: 'New document' }).click();
  await office.getByLabel('PDF file, up to 20 MB').setInputFiles({ name: 'AAA.pdf', mimeType: 'application/pdf', buffer: Buffer.from(b.f.bytes) });
  await office.getByLabel('Title').fill('Which file');
  await b.fill(office, ['Ada Signer', 'which@example.com']);
  await next(office);
  await until(() => uploads || undefined);
  await office.getByRole('button', { name: 'New document' }).click();
  await office.getByText('Chosen: AAA.pdf').waitFor();
  await office.getByLabel('PDF file, up to 20 MB').setInputFiles({ name: 'BBB.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await long.save()) });
  free();
  await page.waitForTimeout(700);
  await office.getByText('Chosen: BBB.pdf').waitFor();
  expect(await titled('Which file')).toEqual([]);
  await next(office);
  await office.getByRole('button', { name: 'Add a signature page at the end' }).click();
  await office.getByText('PDF file: BBB.pdf').waitFor();
  await office.getByText('Page 1 of 2.').first().waitFor();
  expect(await titled('Which file')).toHaveLength(1);
});

check('leaving while the draft is made never makes a second one', async () => {
  const page = await b.software(), office = await b.screens(page);
  let made = 0, free = () => {}; const gate = new Promise<void>(resolve => { free = resolve; });
  await page.route(/\/office\/requests$/, async route => { if (route.request().method() === 'POST') { made++; await gate; } await route.continue(); });
  await office.getByRole('button', { name: 'New document' }).click();
  await office.getByLabel('PDF file, up to 20 MB').setInputFiles(b.pdf);
  await office.getByLabel('Title').fill('Made once');
  await b.fill(office, ['Ada Signer', 'once@example.com']);
  await next(office);
  await until(() => made || undefined);
  await office.getByRole('button', { name: 'New document' }).click();
  await office.getByText('One moment. The document you started is being checked.').waitFor();
  free();
  await office.getByLabel('Title').waitFor();
  expect(await office.getByLabel('Title').inputValue()).toBe('');
  expect(await titled('Made once')).toHaveLength(1);
});

check('boxes stay with their person when people are moved, removed or added', async () => {
  const office = await b.screens(await b.software());
  const first = await b.draft(office, 'Moving people', 'ada@example.com');
  await office.getByRole('button', { name: 'Change the details' }).click();
  for (const [index, name] of ['Ben', 'Cat'].entries()) {
    await office.getByRole('button', { name: 'Add another person' }).click();
    await b.fill(office, [name + ' Signer', name.toLowerCase() + '@example.com'], index + 2);
  }
  await next(office);
  await office.getByRole('heading', { name: 'Check and send' }).waitFor();
  await office.getByText('PDF file: a.pdf').waitFor();
  const three = (await titled('Moving people')).find(request => request.status === 'draft')!;
  expect(three.id).not.toBe(first.id);
  await b.client.replacePlacement(three.id, { mode: 'fields', fields: three.signers.map((signer, index) =>
    ({ signer: signer.key, type: 'signature' as const, page: 1, x: 20 + index * 130, y: 60, width: 120, height: 40 })) });
  const places = async () => {
    const request = (await titled('Moving people')).find(each => each.status === 'draft')!;
    return request.placement.mode === 'fields' ? Object.fromEntries(request.placement.fields.map(field => [request.signers.find(signer => signer.id === field.signerId)!.name, field.x])) : request.placement.mode;
  };
  await open(office, 'Moving people');
  await office.getByRole('button', { name: 'Change the details' }).click();
  await office.getByRole('button', { name: 'Move person 3 up' }).click();
  await office.getByRole('button', { name: 'Remove person 1' }).click();
  await next(office);
  await office.getByText('Box 2: Cat Signer – signature, page 1').waitFor();
  expect(await places()).toEqual({ 'Ben Signer': 150, 'Cat Signer': 280 });

  // Somebody new: the boxes of the others are still there, and only the new one is missing.
  await office.getByRole('button', { name: 'Change the details' }).click();
  await office.getByRole('button', { name: 'Add another person' }).click();
  await b.fill(office, ['Dan Signer', 'dan@example.com'], 3);
  await next(office);
  await office.getByText('The boxes you already placed are here.').waitFor();
  const add = office.getByRole('button', { name: 'Add box to this page' });
  await until(async () => await add.isEnabled() || undefined);
  await office.getByRole('button', { name: 'Save boxes' }).click();
  await office.getByText('Add a signature box for Dan Signer.').waitFor();
  await office.getByRole('combobox', { name: /^Signer/ }).selectOption({ label: 'Dan Signer' });
  await add.click();
  await office.getByRole('button', { name: 'Save boxes' }).click();
  await office.getByText('Box 3: Dan Signer – signature, page 1').waitFor();
  expect(await places()).toMatchObject({ 'Ben Signer': 150, 'Cat Signer': 280, 'Dan Signer': expect.any(Number) });
});

check('leaving a document frees its memory', async () => {
  // Counts what the browser keeps alive for a shown PDF.
  const page = await b.software({ script: `(() => {
    const workers = new Set(), observers = new Set(), listeners = new Set();
    window.alive = () => [workers.size, observers.size, listeners.size];
    const W = window.Worker; window.Worker = class extends W { constructor(...a) { super(...a); workers.add(this); } terminate() { workers.delete(this); super.terminate(); } };
    const R = window.ResizeObserver; window.ResizeObserver = class extends R { observe(...a) { observers.add(this); super.observe(...a); } disconnect() { observers.delete(this); super.disconnect(); } };
    const add = window.addEventListener, remove = window.removeEventListener;
    window.addEventListener = function (type, work, ...rest) { if (type === 'pagehide') listeners.add(work); return add.call(window, type, work, ...rest); };
    window.removeEventListener = function (type, work, ...rest) { if (type === 'pagehide') listeners.delete(work); return remove.call(window, type, work, ...rest); };
  })()` });
  const office = await b.screens(page), alive = () => office.evaluate('alive()') as Promise<number[]>;
  const before = await alive();
  await b.draft(office, 'Memory');
  expect((await alive())[0]).toBe(before[0]! + 1);
  for (let i = 0; i < 2; i++) {
    await office.getByRole('button', { name: 'Change where they sign' }).click();
    await office.getByRole('button', { name: 'Put boxes on the document' }).click();
    await until(async () => await office.getByRole('button', { name: 'Add box to this page' }).isEnabled() || undefined);
    expect((await alive())[2]).toBe(before[2]! + 1);
    await office.getByRole('button', { name: 'Back without saving' }).click();
    await office.getByText('Page 1 of ').first().waitFor();
  }
  await office.getByRole('button', { name: 'Documents', exact: true }).click();
  await until(async () => JSON.stringify(await alive()) === JSON.stringify(before) || undefined);
});

check('an upload waits for its place while colleagues are uploading', async () => {
  const page = await b.software(), office = await b.screens(page), held: ClientRequest[] = [];
  try {
    for (const id of ['busy1', 'busy2']) {
      const { url } = await b.client.createOfficeLink({ id, name: id, email: id + '@example.com' });
      const code = new URLSearchParams(new URL(url).hash.slice(1)).get('c');
      const session = await fetch(b.f.config.baseUrl + OFFICE_ROUTES.startOffice.path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) });
      const { token } = await session.json() as { token: string };
      const upload = httpRequest(b.f.config.baseUrl + '/office/documents?filename=a.pdf', { method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/pdf', 'transfer-encoding': 'chunked', 'idempotency-key': id } });
      upload.on('error', () => {}); upload.write('%PDF'); held.push(upload);
    }
    await page.waitForTimeout(300);
    // A real document does not fit in the buffers on the way, so the answer comes while it is still being sent.
    const big = await PDFDocument.create(); big.addPage();
    await big.attach(randomBytes(12 * 1024 * 1024), 'noise.bin');
    await office.getByRole('button', { name: 'New document' }).click();
    await office.getByLabel('PDF file, up to 20 MB').setInputFiles({ name: 'big.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await big.save()) });
    await b.fill(office, ['Ada Signer', 'waiting@example.com']);
    await next(office);
    await office.getByText('Other documents are being uploaded. Yours is next').waitFor();
    held[0]!.destroy();
    await office.getByRole('heading', { name: 'Where do they sign?' }).waitFor();
  } finally { for (const upload of held) upload.destroy(); }
});
