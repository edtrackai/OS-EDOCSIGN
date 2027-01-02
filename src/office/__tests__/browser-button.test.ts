import type { Frame, Page } from 'playwright-core';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { databaseUrl } from '../../store/__tests__/database.js';
import { until } from '../../__tests__/integration-fixture.js';
import { signFromLink } from '../../../examples/outside-client/client.mjs';
import { officeBrowser } from './browser-fixture.js';
import { words } from './fixture.js';

// "Send for signing" on a record of the example software, with a template and with a PDF it makes itself.
let b: Awaited<ReturnType<typeof officeBrowser>>;
beforeAll(async () => { if (databaseUrl) b = await officeBrowser(); }, 60_000);
afterAll(async () => { await b?.close(); }, 30_000);
const check = (name: string, run: () => Promise<void>) => test.skipIf(!databaseUrl)(name, async () => {
  b.state.problems.length = 0;
  try { await run(); } catch (error) { await b.failed(name.replace(/\W+/g, '-').slice(0, 40)); throw error; }
  expect(b.state.problems).toEqual([]);
}, 60_000);
const person = (id: string) => ({ person: { id, name: id[0]!.toUpperCase() + id.slice(1) + ' Sender', email: id + '@example.com' } });
const LEASE = 'Send the lease for signing', REPORT = 'Send the handover report for signing';
const press = (office: Frame, name: string) => office.getByRole('button', { name, exact: true }).click();
async function record(id: string) {
  b.state.user = person(id);
  const page = await b.software();
  await b.screens(page);
  await page.getByRole('button', { name: 'Flat 4' }).click();
  return page;
}
async function open(page: Page, button: string) {
  const before = b.state.opened;
  await page.getByRole('button', { name: button }).click();
  await until(() => b.state.opened > before || undefined);
  return b.screens(page);
}
const ready = (office: Frame) => office.getByRole('heading', { name: 'Check and send' }).waitFor();
async function send(page: Page, office: Frame) {
  await office.getByText('1 of 1').first().waitFor();
  const button = office.getByRole('button', { name: /^Send to (?!many$)/ });
  await office.getByRole('checkbox').check();
  await until(async () => await button.getAttribute('aria-disabled') === 'false' || undefined);
  await button.click();
  await office.getByText('Sent. Each person gets an email').waitFor();
  await page.getByText('Flat 4. The document was sent.').waitFor();
}
const all = async (title: string) => (await b.client.listRequests()).data.filter(request => request.title === title);

check('a complete record opens the finished document, and pressing again finds it wherever it stands', async () => {
  const page = await record('ann');
  let office = await open(page, LEASE);
  await ready(office);
  await office.getByText('Terry Tenant – terry@example.com').waitFor();
  await b.shot(page, 'g1-ready');
  const [first] = await all('Lease agreement');
  expect(first).toMatchObject({ status: 'draft', metadata: { record: 'flat-4', document: 'lease' }, template: { values: { address: '4 Main Street, Example Town', first_day: '2027-02-01', rent: '950.00' } } });
  const pdf = await words(await b.client.download(first!.id, 'presented'));
  for (const text of ['4 Main Street, Example Town', '1 February 2027', '£950.00']) expect(pdf).toContain(text);

  office = await open(page, LEASE);
  await office.getByText('You started this document before. Nothing has been sent yet.').waitFor();
  expect(await all('Lease agreement')).toHaveLength(1);

  // Corrected, sent and pressed again: it is the corrected one that shows.
  await press(office, 'Change the details');
  await office.getByLabel('Address', { exact: true }).fill('5 Main Street');
  await office.getByLabel('Title').fill('Lease agreement');
  await press(office, 'Next: where they sign');
  await ready(office);
  await send(page, office);
  await signFromLink(await until(() => b.f.mailbox('terry@example.com')));
  await until(async () => (await all('Lease agreement')).some(request => request.status === 'completed') || undefined);
  office = await open(page, LEASE);
  await office.getByText('You made this document before.').waitFor();
  await office.getByText('Status: Finished').waitFor();
  await b.shot(page, 'g2-again');
  await press(office, 'Make another one');
  await ready(office);
  expect((await all('Lease agreement')).map(request => request.status).sort()).toEqual(['completed', 'draft', 'voided']);
  // Deleted: it can be made again.
  await press(office, 'Delete this draft');
  await press(office, 'Yes, delete it');
  await office.getByRole('heading', { name: 'Documents' }).waitFor();
  office = await open(page, LEASE);
  await office.getByText('Status: Deleted before it was sent').waitFor();
  await press(office, 'Make it again');
  await ready(office);
  // The rest of the screens is there as always.
  await press(office, 'New document');
  await office.getByLabel('PDF file, up to 20 MB').waitFor();
  await page.close();
});

check('an incomplete record opens the form with what is known, and the first problem marked', async () => {
  Object.assign(b.record, { address: '', rent: '1000', tenant: { name: 'Terry  Tenant', email: '' } });
  const page = await record('bea');
  let office = await open(page, LEASE);
  await office.getByText('Address has to be filled in.').waitFor();
  expect(await office.getByLabel('Address', { exact: true }).getAttribute('aria-invalid')).toBe('true');
  expect(await office.getByLabel('First day').inputValue()).toBe('2027-02-01');
  expect(await office.getByLabel('Rent each month').inputValue()).toBe('1000');
  const tenant = office.getByRole('group', { name: 'Person 1: Tenant' });
  expect(await tenant.getByLabel('Full name').inputValue()).toBe('Terry Tenant');
  await b.shot(page, 'g3-incomplete');
  // Going somewhere else keeps it.
  await press(office, 'Documents');
  await press(office, 'New document');
  await office.getByLabel('Address', { exact: true }).fill('6 Main Street');
  await tenant.getByLabel('Email address').fill('terry@example.com');
  await press(office, 'Next: check and send');
  await ready(office);
  office = await open(page, LEASE);
  await office.getByText('You started this document before.').waitFor();
  expect((await all('Lease agreement')).filter(request => request.template?.values?.address === '6 Main Street')).toHaveLength(1);

  // What only the service finds: a text that is too long for its place, and an address that is none.
  Object.assign(b.record, { address: 'Long Street '.repeat(20), tenant: { name: 'Terry Tenant', email: 'terry@example.com' } });
  office = await open(page, LEASE);
  await office.locator('#problem').filter({ hasText: 'Address' }).waitFor();
  expect(await office.getByLabel('Address', { exact: true }).inputValue()).toContain('Long Street Long');
  await page.close();
});

check('a PDF of the software opens the same way, and can be completed, corrected and sent', async () => {
  Object.assign(b.record, { address: '4 Main Street', tenant: { name: '', email: '' }, reportId: null });
  const page = await record('cleo');
  let office = await open(page, REPORT);
  await office.getByText('Person 1 needs a name.').waitFor();
  // The PDF is settled, so there is nothing else to choose, until the person wants an empty form.
  await office.getByText('PDF file: handover-report.pdf').waitFor();
  expect(await office.getByLabel('PDF file, up to 20 MB').count()).toBe(0);
  expect(await office.getByRole('combobox', { name: 'From a template' }).count()).toBe(0);
  await b.shot(page, 'g4-own-pdf');
  await b.fill(office, ['Terry Tenant', 'cleo-tenant@example.com']);
  await press(office, 'Next: where they sign');
  await press(office, 'Add a signature page at the end');
  await ready(office);
  expect(await all('Handover report')).toHaveLength(1);
  await office.getByRole('heading', { name: 'Who signs' }).waitFor();

  // A complete record. It is another document, because the data changed.
  b.record.tenant = { name: 'Terry Tenant', email: 'cleo-tenant@example.com' };
  office = await open(page, REPORT);
  await ready(office);
  await office.getByText('Box 1: Terry Tenant – signature, page 1').waitFor();
  office = await open(page, REPORT);
  await office.getByText('You started this document before.').waitFor();
  expect(await all('Handover report')).toHaveLength(2);
  await press(office, 'Change the details');
  await office.getByLabel('Title').fill('Handover report, corrected');
  await press(office, 'Next: where they sign');
  await ready(office);
  await office.getByText('Box 1: Terry Tenant – signature, page 1').waitFor();
  await send(page, office);
  office = await open(page, REPORT);
  await office.getByText('Status: Waiting for signatures').waitFor();
  await office.getByRole('button', { name: 'Make another one' }).waitFor();
  expect((await all('Handover report, corrected'))[0]).toMatchObject({ status: 'in_progress', documentId: b.record.reportId });
  await page.close();
});

check('pressing twice at the same moment makes one', async () => {
  Object.assign(b.record, { address: '7 Main Street', tenant: { name: 'Terry Tenant', email: 'terry@example.com' } });
  b.state.user = person('dora');
  const pages = [await b.software(), await b.software()];
  for (const page of pages) { await b.screens(page); await page.getByRole('button', { name: 'Flat 4' }).click(); }
  const offices = await Promise.all(pages.map(page => open(page, LEASE)));
  await Promise.all(offices.map(ready));
  expect((await all('Lease agreement')).filter(request => request.template?.values?.address === '7 Main Street')).toHaveLength(1);
  // One of them sends it. The other one only learns where it stands.
  await send(pages[0]!, offices[0]!);
  await offices[1]!.getByRole('checkbox').check();
  await offices[1]!.getByRole('button', { name: /^Send to (?!many$)/ }).click();
  await offices[1]!.getByText('Status: Waiting for signatures').waitFor();
  for (const page of pages) await page.close();
  // The browser writes down that the second call was refused.
  b.state.problems.length = 0;
});

check('the boxes of the software stay when the person has to change something', async () => {
  const document = await b.client.uploadPdf(b.f.bytes, 'order.pdf'), box = { signer: 'buyer', page: 1, x: 40 };
  b.state.user = { ...person('eli'), start: { documentId: document.id, title: 'Order 17', signers: [{ key: 'buyer', name: 'A very long name '.repeat(8).trim(), email: 'buyer@example.com', order: 1 }, { key: 'seller', name: 'Sam Seller', email: 'sam@example.com', order: 2 }],
    placement: { mode: 'fields', fields: [{ ...box, type: 'signature', y: 300, width: 160, height: 50 }, { ...box, type: 'name', y: 360, width: 70, height: 20 }, { ...box, signer: 'seller', type: 'signature', x: 300, y: 300, width: 160, height: 50 }] } } };
  const page = await b.software(), office = await b.screens(page);
  await office.getByText('Person 1, name: This name is too long for its box. Use a shorter one, or make its box larger in the next step.').waitFor();
  expect(await office.getByLabel('When do they get the document?').inputValue()).toBe('ordered');
  await b.fill(office, ['Bo Buyer', 'buyer@example.com']);
  await press(office, 'Next: where they sign');
  await press(office, 'Save boxes');
  await ready(office);
  await office.getByRole('heading', { name: 'They sign one after another' }).waitFor();
  for (const line of ['Box 1: Bo Buyer – signature, page 1', 'Box 2: Bo Buyer – name, page 1', 'Box 3: Sam Seller – signature, page 1']) await office.getByText(line).waitFor();
  expect((await all('Order 17'))[0]!.signers.map(({ key, order }) => [key, order])).toEqual([['buyer', 1], ['seller', 2]]);
  await page.close();
});

check('the person can put the prepared PDF aside and start with an empty form', async () => {
  Object.assign(b.record, { tenant: { name: '', email: '' } });
  const page = await record('gus'), office = await open(page, REPORT);
  await office.getByText('This document comes from your software.').waitFor();
  await press(office, 'Start with an empty form');
  await office.getByLabel('PDF file, up to 20 MB').waitFor();
  await office.getByRole('combobox', { name: 'From a template' }).waitFor();
  expect(await office.getByLabel('Title').inputValue()).toBe('');
  expect(await office.getByText('handover-report.pdf').count()).toBe(0);
  await page.close();
});

check('only the signing screens can say that a document was sent', async () => {
  const page = await record('finn');
  await open(page, LEASE);
  const say = "postMessage({ type: 'osedocsign:sent', requestId: 'x' }, '*')";
  await page.evaluate("window." + say);
  await page.evaluate("document.body.append(document.createElement('iframe'))");
  const other = await until(() => page.frames().find(frame => frame !== page.mainFrame() && !frame.url().startsWith('http')));
  await other.evaluate("parent." + say);
  await page.waitForTimeout(500);
  await page.getByText('Flat 4. What should the tenant sign?').waitFor();
  await page.close();
});
