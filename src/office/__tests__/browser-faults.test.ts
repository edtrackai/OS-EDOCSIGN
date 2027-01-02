import pg from 'pg';
import type { Route } from 'playwright-core';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { databaseUrl } from '../../store/__tests__/database.js';
import { until } from '../../__tests__/integration-fixture.js';
import { officeBrowser } from './browser-fixture.js';

// What the office screens say and do when something goes wrong in the middle.
let b: Awaited<ReturnType<typeof officeBrowser>>;
beforeAll(async () => { if (databaseUrl) b = await officeBrowser(); }, 60_000);
afterAll(async () => { await b?.close(); }, 30_000);
const check = (name: string, run: () => Promise<void>) => test.skipIf(!databaseUrl)(name, async () => {
  try { await run(); } catch (error) { await b.failed(name.replace(/\W+/g, '-').slice(0, 40)); throw error; }
}, 40_000);
const mailTo = (email: string) => b.f.mail.filter(mail => mail.to.email === email).length;
/** Holds one kind of call until it is let go. */
async function hold(page: Awaited<ReturnType<typeof b.software>>, path: RegExp, method = 'POST') {
  let free = () => {}, seen = () => {};
  const gate = new Promise<void>(resolve => { free = resolve; }), arrived = new Promise<void>(resolve => { seen = resolve; });
  await page.route(path, async (route: Route) => { if (route.request().method() === method) { seen(); await gate; } await route.continue().catch(() => {}); });
  return { arrived, free };
}

check('a draft deleted elsewhere is never shown as sent', async () => {
  const office = await b.screens(await b.software());
  const request = await b.draft(office, 'Deleted elsewhere', 'deleted@example.com');
  await b.client.voidRequest(request.id, 'Not wanted');
  await office.getByRole('checkbox').check();
  await office.getByRole('button', { name: 'Send to Ada Signer' }).click();
  await office.getByText('This draft was deleted in the meantime. It was not sent.').waitFor();
  await office.getByText('Status: Deleted before it was sent').waitFor();
  await office.getByText('was never invited').waitFor();
  const shown = await office.locator('main').innerText();
  expect(shown).not.toContain('Sent');
  expect(shown).toContain('Made: ');
  expect(mailTo('deleted@example.com')).toBe(0);
});

check('a lost answer and a double click send once, and the page says it was sent', async () => {
  const page = await b.software(), office = await b.screens(page);
  const request = await b.draft(office, 'Lost answer', 'lost@example.com');
  await page.route(/\/send$/, async route => { await route.fetch(); await route.abort(); }, { times: 1 });
  await office.getByRole('checkbox').check();
  await office.getByRole('button', { name: 'Send to Ada Signer' }).dblclick();
  await office.getByText('Sent. Each person gets an email').waitFor();
  await until(() => mailTo('lost@example.com') || undefined);
  expect((await b.client.evidence(request.id)).filter(event => event.type === 'sent')).toHaveLength(1);
  expect(mailTo('lost@example.com')).toBe(1);
});

check('boxes changed elsewhere show the document again instead of sending it', async () => {
  const office = await b.screens(await b.software());
  const request = await b.draft(office, 'Boxes moved', 'moved@example.com');
  await b.client.replacePlacement(request.id, { mode: 'fields', fields: [{ signer: 'person1', type: 'signature', page: 1, x: 40, y: 60, width: 160, height: 50 }] });
  await office.getByRole('checkbox').check();
  await office.getByRole('button', { name: 'Send to Ada Signer' }).click();
  await office.getByText('The boxes were changed in another window.').waitFor();
  await office.getByText('Box 1: Ada Signer – signature, page 1').waitFor();
  expect(await office.getByRole('checkbox').isChecked()).toBe(false);
  expect(mailTo('moved@example.com')).toBe(0);
});

check('nothing can be changed while the PDF is checked', async () => {
  const page = await b.software(), office = await b.screens(page);
  const upload = await hold(page, /\/office\/documents/);
  await office.getByRole('button', { name: 'New document' }).click();
  await office.getByLabel('PDF file, up to 20 MB').setInputFiles(b.pdf);
  await b.fill(office, ['Ada Signer', 'busy@example.com']);
  await office.getByRole('button', { name: 'Next: where they sign' }).click();
  await upload.arrived;
  const locked = (name: string) => office.getByLabel(name, { exact: true }).evaluate((node: any) => Boolean(node.closest('[inert]')));
  expect([await locked('Title'), await locked('Email address'), await locked('PDF file, up to 20 MB')]).toEqual([true, true, true]);
  upload.free();
  await office.getByRole('heading', { name: 'Where do they sign?' }).waitFor();
});

check('a slow answer never takes the person away from a later screen', async () => {
  const page = await b.software(), office = await b.screens(page);
  const request = await b.draft(office, 'Slow sending', 'slow@example.com');
  const sending = await hold(page, /\/send$/);
  await office.getByRole('checkbox').check();
  await office.getByRole('button', { name: 'Send to Ada Signer' }).click();
  await sending.arrived;
  await office.getByRole('button', { name: 'New document' }).click();
  await office.getByLabel('Title').fill('Something new');
  sending.free();
  await until(async () => (await b.client.getRequest(request.id)).sentAt ?? undefined);
  await page.waitForTimeout(500);
  expect(await office.getByLabel('Title').inputValue()).toBe('Something new');
  // Leaving the form keeps what was typed.
  await office.getByRole('button', { name: 'Documents', exact: true }).click();
  await office.getByRole('button', { name: 'Slow sending' }).waitFor();
  await office.getByRole('button', { name: 'New document' }).click();
  await office.getByText('The document you started is still here.').waitFor();
  expect(await office.getByLabel('Title').inputValue()).toBe('Something new');
  await office.getByRole('button', { name: 'Start with an empty form' }).click();
  expect(await office.getByLabel('Title').inputValue()).toBe('');
});

check('a draft is only deleted after a second answer, and the list filter works with the keyboard', async () => {
  const office = await b.screens(await b.software());
  const request = await b.draft(office, 'To be deleted');
  await office.getByRole('button', { name: 'Delete this draft' }).click();
  await office.getByRole('button', { name: 'Keep it' }).click();
  expect((await b.client.getRequest(request.id)).status).toBe('draft');
  await office.getByRole('button', { name: 'Delete this draft' }).click();
  await office.getByRole('button', { name: 'Yes, delete it' }).click();
  await office.getByRole('heading', { name: 'Documents' }).waitFor();
  expect((await b.client.getRequest(request.id)).status).toBe('voided');
  const filter = office.getByRole('combobox', { name: /^Show/ });
  await filter.selectOption('in_progress');
  await until(async () => await office.getByRole('button', { name: 'To be deleted' }).count() === 0 || undefined);
  // The list changed and the filter is still the same control, with its choice.
  await filter.selectOption('voided');
  await office.getByRole('button', { name: 'To be deleted' }).waitFor();
  expect(await filter.inputValue()).toBe('voided');
});

check('a damaged download is refused', async () => {
  const page = await b.software(), office = await b.screens(page);
  const request = await b.draft(office, 'Damaged');
  await office.getByRole('checkbox').check();
  await office.getByRole('button', { name: 'Send to Ada Signer' }).click();
  await office.getByText('Sent. Each person').waitFor();
  await page.route(new RegExp(request.id + '/files/original'), route => route.fulfill({ status: 200, contentType: 'application/pdf', body: 'damaged' }));
  let saved = false; page.on('download', () => { saved = true; });
  await office.getByRole('button', { name: 'Download: Original' }).click();
  await office.getByText('The downloaded file is not complete. Try again.').waitFor();
  expect(saved).toBe(false);
});

check('using the page keeps the session open', async () => {
  const page = await b.software({ clock: true }), office = await b.screens(page);
  let asked = 0;
  page.on('request', request => { if (request.url().endsWith('/office/session') && request.method() === 'GET') asked++; });
  await office.getByRole('button', { name: 'New document' }).click();
  await office.getByLabel('Title').fill('a');
  expect(asked).toBe(0);
  await page.clock.fastForward(6 * 60_000);
  await office.getByLabel('Title').fill('ab');
  await until(() => asked || undefined);
  await office.getByLabel('Title').fill('abc');
  expect(asked).toBe(1);
});

check('the open page keeps asking whether the person may go on, and the screens go when they may not', async () => {
  const user = b.state.user;
  const page = await b.software({ clock: true }), office = await b.screens(page);
  const answers: number[] = [];
  page.on('response', response => { if (response.url().endsWith('/signing-open')) answers.push(response.status()); });
  await page.clock.fastForward(5 * 60_000);
  await until(() => answers.length || undefined);
  // One lost answer closes nothing.
  await page.route('**/signing-open', route => route.fulfill({ status: 502, body: '{}' }));
  await page.clock.fastForward(5 * 60_000);
  await until(() => answers.length === 2 || undefined);
  await page.unroute('**/signing-open');
  expect(await office.getByRole('button', { name: 'New document' }).isVisible()).toBe(true);
  try {
    b.state.user = null;
    await page.clock.fastForward(5 * 60_000);
    await page.getByText('The signing screens were closed').waitFor();
    expect([answers, await page.locator('iframe').count()]).toEqual([[200, 502, 401], 0]);
    // Nothing asks any more once the screens are gone.
    await page.clock.fastForward(20 * 60_000);
    expect(answers).toHaveLength(3);
  } finally { b.state.user = user; }
});

check('the example listens only to its own frame, and refuses requests from another website', async () => {
  const page = await b.software(), office = await b.screens(page);
  const end = { type: 'osedocsign:session-ended' };
  // The same words from the page itself, and from another frame.
  await page.evaluate(`window.postMessage(${JSON.stringify(end)}, '*')`);
  await page.evaluate(`{ const other = document.createElement('iframe'); document.body.append(other); const script = other.contentDocument.createElement('script'); other.contentWindow.parent.postMessage(${JSON.stringify(end)}, '*'); }`);
  await page.waitForTimeout(300);
  await office.getByText('Example Ltd · Ann Sender').waitFor();
  expect(await page.getByText('The signing screens were closed').count()).toBe(0);
  const ask = (site: string) => fetch(`http://localhost:${b.port}/signing-link`, { method: 'POST', headers: { 'sec-fetch-site': site } }).then(response => response.status);
  expect([await ask('same-origin'), await ask('cross-site'), await ask('same-site'), await ask('none')]).toEqual([200, 403, 403, 403]);
  const user = b.state.user; b.state.user = null;
  try { expect(await ask('same-origin')).toBe(401); } finally { b.state.user = user; }
});

check('going to another part of the software ends the session', async () => {
  b.state.user = { person: { id: 'visitor', name: 'Visitor', email: 'visitor@example.com' } };
  const page = await b.software();
  await b.screens(page);
  const admin = new pg.Client({ connectionString: b.f.db.adminUrl });
  await admin.connect();
  try {
    const sessions = async () => (await admin.query("SELECT count(*)::int AS count FROM esign.office_sessions WHERE data::text LIKE '%visitor@example.com%' AND data->>'endedAt' IS NULL")).rows[0].count as number;
    expect(await sessions()).toBe(1);
    await page.getByRole('button', { name: 'Home' }).click();
    await until(async () => await sessions() === 0 || undefined);
    expect(await page.locator('iframe').count()).toBe(0);
  } finally { await admin.end(); }
});
