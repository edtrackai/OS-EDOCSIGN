import { readFileSync } from 'node:fs';
import type { Download, Frame, Page } from 'playwright-core';
import pg from 'pg';
import { afterAll, beforeAll, expect, test } from 'vitest';
import type { Template } from '../../contract/index.js';
import { databaseUrl } from '../../store/__tests__/database.js';
import { until } from '../../__tests__/integration-fixture.js';
import { signFromLink } from '../../../examples/outside-client/client.mjs';
import { officeBrowser } from './browser-fixture.js';

// One template and a table: everybody in it gets their own document, and somebody can follow what happens to each.
let b: Awaited<ReturnType<typeof officeBrowser>>, template: Template, admin: pg.Client;
beforeAll(async () => {
  if (!databaseUrl) return;
  b = await officeBrowser();
  admin = new pg.Client({ connectionString: b.f.db.adminUrl });
  await admin.connect();
  // The company gets its account when somebody opens the screens for the first time.
  const first = await b.software();
  await b.screens(first);
  await first.close();
  const document = await b.client.uploadPdf(b.f.bytes, 'Rent.pdf'), field = { page: 1, width: 200, height: 20, x: 40 };
  template = await b.client.createTemplate({ name: 'Rent letter', documentId: document.id, title: 'Your new rent', roles: [{ key: 'tenant', label: 'Tenant', order: 1 }],
    placement: { mode: 'fields', fields: [{ signer: 'tenant', type: 'signature', page: 1, x: 40, y: 700, width: 150, height: 40 }] },
    blanks: [{ key: 'from', label: 'First day', kind: 'date', required: true, size: 11, boxes: [{ ...field, y: 100 }] }, { key: 'rent', label: 'Rent', kind: 'money', symbol: '£', required: true, size: 11, boxes: [{ ...field, y: 140 }] },
      { key: 'note', label: 'Note', kind: 'lines', required: false, size: 11, boxes: [{ ...field, y: 180, height: 60 }] }] });
}, 60_000);
afterAll(async () => { await admin?.end(); await b?.close(); }, 30_000);
const check = (name: string, run: () => Promise<void>) => test.skipIf(!databaseUrl)(name, async () => {
  b.state.problems.length = 0;
  try { await run(); } catch (error) { await b.failed(name.replace(/\W+/g, '-').slice(0, 40)); throw error; }
}, 60_000);
async function screens(width?: number) {
  const page = await b.software(width ? { width } : {});
  return { page, office: await b.screens(page) };
}
const press = (office: Frame, name: string | RegExp) => office.getByRole('button', { name, exact: typeof name === 'string' }).click();
const box = (office: Frame, name: string) => office.getByRole('group', { name, exact: true });
const csv = (name: string, text: string) => ({ name, mimeType: 'text/csv', buffer: Buffer.from(text) });
const noSidewaysScroll = async (office: Frame) => expect(await office.evaluate('document.documentElement.scrollWidth <= document.documentElement.clientWidth')).toBe(true);
async function saved(page: Page, office: Frame, name: string) {
  const [download] = await Promise.all([page.waitForEvent('download'), press(office, name)]) as [Download, void];
  return { name: download.suggestedFilename(), text: readFileSync(await download.path(), 'utf8') };
}
async function begin(office: Frame) {
  await press(office, 'Send to many');
  await office.getByLabel('Template').selectOption({ label: 'Rent letter' });
  await press(office, 'Use this template');
  await office.getByRole('heading', { name: '1. The table' }).waitFor();
}
const table = (...rows: string[]) => ['Name;Email;Start;Amount;Extra', ...rows].join('\r\n');

check('somebody gives a table, leaves out the wrong row, looks at a document, sends all and follows them', async () => {
  const { page, office } = await screens();
  await begin(office);
  const empty = await saved(page, office, 'Save an empty table with the right columns');
  expect(empty.text).toContain('"Tenant: full name"');

  const file = office.getByLabel('Table file (CSV)');
  await file.setInputFiles(csv('bad.csv', 'Name;Email\r\n"Ada;ada@example.com'));
  await office.getByRole('alert').waitFor();
  await file.setInputFiles(csv('rents.csv', table('Ada <b>Signer</b>;ada@example.com;03/02/2027;1.250,50;', 'Zoë Tenant;zoe@example.com;04/02/2027;900,00;"Two\nlines"', 'Bob;bob@;30/30/2027;abc;', 'Cem;cem@example.com;05/02/2027;1.000,00;')));
  await office.getByRole('heading', { name: 'rents.csv: 4 documents' }).waitFor();
  expect(await office.locator('b').count()).toBe(0);
  await office.getByText('Name: Zoë Tenant').waitFor();
  // Only what leaves no doubt is chosen.
  expect(await box(office, 'Tenant: full name').getByLabel('Comes from').inputValue()).toBe('0');
  expect(await box(office, 'First day').getByLabel('Comes from').inputValue()).toBe('');
  await press(office, 'Check all rows');
  await office.getByRole('alert').getByText('First day: Choose the column that has it.').waitFor();
  await box(office, 'First day').getByLabel('Comes from').selectOption({ label: 'Column: Start' });
  await box(office, 'Rent').getByLabel('Comes from').selectOption({ label: 'Column: Amount' });
  await box(office, 'Rent').getByText('“1.250,50” is printed as £1,250.50.').waitFor();
  await box(office, 'Note (can stay empty)').getByLabel('Comes from').selectOption({ label: 'Column: Extra' });
  await press(office, 'Check all rows');
  await office.getByRole('alert').getByText('Say how they are written').waitFor();
  await box(office, 'First day').getByLabel('How are the dates written?').selectOption('dmy');
  await box(office, 'First day').getByText('“03/02/2027” is printed as 3 February 2027.').waitFor();
  await b.shot(page, 'm1-columns');
  await press(office, 'Check all rows');
  await office.getByRole('heading', { name: '3 documents are right, 1 is not' }).waitFor();
  const wrong = await office.getByRole('listitem').filter({ hasText: /^Row 4, / }).allTextContents();
  // Every wrong cell of the row in one go, each only once. The number is the one of the spreadsheet, where a cell with two lines made no row.
  expect(wrong.map(text => text.replace(/^Row 4, ([^:]+:?[^:]*): .*$/s, '$1')).sort()).toEqual(['First day', 'Rent', 'Tenant: email address']);
  await b.shot(page, 'm2-wrong');
  // Going back and forth loses nothing.
  await press(office, 'Documents');
  await press(office, 'Send to many');
  await press(office, 'Go on with the table you started');
  expect(await box(office, 'First day').getByLabel('How are the dates written?').inputValue()).toBe('dmy');
  await press(office, 'Check all rows');
  await press(office, 'Leave this row out and check again');

  await office.getByRole('heading', { name: 'Check and send' }).waitFor();
  await office.getByText('3 documents go out today.').waitFor();
  await office.getByText('3 people get an email, all today.').waitFor();
  const send = office.getByRole('button', { name: 'Send 3 documents' });
  await office.getByText('This is document 1, from row 2 of your table.').waitFor();
  const agree = office.getByRole('checkbox');
  await until(async () => await office.getByText('Tick the statement first.').count() ? true : (await send.click({ force: true }), undefined));
  expect((await admin.query("SELECT 1 FROM esign.batches WHERE data->>'state'<>'checked'")).rowCount).toBe(0);
  await office.getByLabel('Document number, from 1 to 3').fill('3');
  await press(office, 'Show this document');
  await office.getByText('This is document 3, from row 5 of your table.').waitFor();
  await b.shot(page, 'm3-check');
  await agree.check();
  await send.dblclick();
  await office.getByText('All documents were sent.').waitFor({ timeout: 30_000 });
  await office.getByText(/^3 documents: 3 /).waitFor();
  await b.shot(page, 'm4-list');
  expect((await b.client.listRequests()).data.map(({ title, signers }) => [title, signers[0]!.name]).sort()).toEqual([['Your new rent', 'Ada <b>Signer</b>'], ['Your new rent', 'Cem'], ['Your new rent', 'Zoë Tenant']]);
  await signFromLink(await until(() => b.f.mailbox('zoe@example.com')), { method: 'typed', typedName: 'Zoë Tenant' });
  await until(async () => { await press(office, 'Refresh'); return await office.getByText(/1 signed by everyone|1 completed|1 finished/i).count() || undefined; });
  const list = await saved(page, office, 'Save this list as a table');
  expect(list.text.split('\r\n').filter(Boolean)).toHaveLength(4);
  await press(office, /^2\. Zoë Tenant$/);
  await press(office, 'Open the table it came from');
  await office.getByText('All documents were sent.').waitFor();
  // The same table once more needs a tick of its own.
  await begin(office);
  await office.getByLabel('Or paste the rows here').fill('Name\tEmail\tFirst day\tRent\nCem\tcem@example.com\t2027-02-05\t1000.00');
  await press(office, 'Use the pasted rows');
  // Nobody confirms what the page could not show.
  await page.route('**/rows/1/document', route => route.fulfill({ status: 404, contentType: 'application/json', body: '{"error":{"code":"not_found","message":"Gone"}}' }));
  await press(office, 'Check all rows');
  await office.getByText(/sent with the same texts before/).waitFor();
  await office.getByRole('checkbox').nth(1).check();
  const once = office.getByRole('button', { name: 'Send 1 document' });
  await office.getByRole('checkbox').first().check();
  await once.click({ force: true });
  await office.getByText('The first document has to be shown completely first.').waitFor();
  await page.unroute('**/rows/1/document');
  await press(office, 'Show this document');
  await office.getByText('This is document 1').waitFor();
  await office.getByRole('checkbox').first().uncheck();
  await until(async () => { await once.click({ force: true }); return await office.getByText('Tick that you want to send').count() || undefined; });
  expect(b.state.problems.filter(text => !text.includes('404'))).toEqual([]);
  await page.close();
});

check('on a phone somebody stops a table, sends the rest again and saves the rows that did not go out', async () => {
  const batch = (await admin.query("SELECT id FROM esign.batches WHERE data->>'state'='finished'")).rows[0].id as string;
  const person = (name: string, email: string) => ({ people: [{ role: 'tenant', name, email }], values: { from: '2027-02-03', rent: '950' } });
  await admin.query("UPDATE esign.batches SET data=jsonb_set(data,'{state}','\"running\"') WHERE id=$1", [batch]);
  await admin.query("UPDATE esign.batch_rows SET state='waiting',request_id=NULL,data=$2 WHERE batch_id=$1 AND row=1", [batch, person('Ada', 'ada2@example.com')]);
  await admin.query("UPDATE esign.batch_rows SET state='failed',request_id=NULL,reason='invalid_request',data=$2 WHERE batch_id=$1 AND row=3", [batch, person('Cem', 'cem2@example.com')]);
  // There is never a second request for a row, so the ones above must not belong to these rows any more.
  await admin.query("UPDATE esign.requests SET data=data-'batch' WHERE data->'batch'->>'id'=$1 AND data->'batch'->>'row'<>'2'", [batch]);
  const { page, office } = await screens(320);
  await press(office, 'Send to many');
  await noSidewaysScroll(office);
  await b.shot(page, 'm5-phone-all');
  await press(office, 'Rent letter');
  await office.getByText('The documents go out one after another.').waitFor();
  await noSidewaysScroll(office);
  // Only the keyboard, from here to the end of the stop.
  await office.getByRole('button', { name: 'Stop', exact: true }).focus();
  await page.keyboard.press('Enter');
  expect(await office.evaluate('document.activeElement.textContent')).toBe('Keep sending');
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Enter');
  await office.getByText('Stopped. What was sent before can still be signed.').waitFor();
  // The top of the page, the numbers and the list say the same.
  await office.getByText('Stopped. 1 of 3 documents went out.').waitFor();
  await office.getByText(/^3 documents: 2 not gone out, 1 /).waitFor();
  await office.getByText('Not gone out · Sending stopped before its turn').waitFor();
  await office.getByText('Not gone out · What the table says').waitFor();
  await office.getByRole('heading', { name: '2 documents have not gone out' }).waitFor();
  await b.shot(page, 'm6-phone-stopped');
  const again = await saved(page, office, 'Save the rows that did not go out');
  expect(again.text).toContain('cem2@example.com');
  expect(again.text).not.toContain('ada2@example.com');
  await office.getByLabel('Show').selectOption({ label: 'Not gone out' });
  expect(await office.getByRole('listitem').filter({ hasText: /^\d\. / }).count()).toBe(2);
  // One of the two got the same with another table in the meantime.
  await admin.query("INSERT INTO esign.batches SELECT account_id,'bat_else',data||'{\"id\":\"bat_else\",\"state\":\"finished\"}' FROM esign.batches WHERE id=$1", [batch]);
  await admin.query("INSERT INTO esign.batch_rows(account_id,batch_id,row,state,fingerprint,changed_at) SELECT account_id,'bat_else',1,'sent',fingerprint,now() FROM esign.batch_rows WHERE batch_id=$1 AND row=3", [batch]);
  await press(office, 'Refresh');
  await office.getByText(/^Not gone out · The same went out with another table on /).waitFor();
  await press(office, 'Send 1 document');
  await office.getByText('Tick the statement first.').waitFor();
  await noSidewaysScroll(office);
  await b.shot(page, 'm9-phone-sent-before');
  await office.getByLabel(/^The people of 1 of them got the same/).check();
  await office.getByRole('checkbox').last().check();
  await press(office, 'Send these 2 documents');
  await until(async () => { await press(office, 'Refresh'); return await office.getByText('All documents were sent.').count() || undefined; });
  await until(() => b.f.mailbox('cem2@example.com'));
  await admin.query("DELETE FROM esign.batches WHERE id='bat_else'");

  await begin(office);
  await office.getByLabel('Table file (CSV)').setInputFiles(csv(again.name, again.text));
  await office.getByRole('heading', { name: '1 document' }).waitFor();
  expect(await box(office, 'Rent').getByLabel('Comes from').inputValue()).not.toBe('');
  await noSidewaysScroll(office);
  await b.shot(page, 'm7-phone-columns');
  // It came from the service, so nothing has to be asked about it.
  await press(office, 'Check all rows');
  await office.getByText('This is document 1').waitFor();
  await noSidewaysScroll(office);
  await b.shot(page, 'm8-phone-check');
  expect(b.state.problems).toEqual([]);
  await page.close();
});

check('an open page that nobody uses stops asking, so that the session can end', async () => {
  await admin.query("UPDATE esign.batches SET data=data||'{\"state\":\"running\"}' WHERE data->>'state'='finished'");
  // It waits for a later day. Without that the service would find nothing to send and end it, in the middle of this check.
  await admin.query("INSERT INTO esign.jobs(account_id,id,data,due) SELECT account_id,'later_'||id,jsonb_build_object('kind','send_batch_row','accountId',account_id,'batchId',id,'row',1,'round',0),now()+interval '1 day' FROM esign.batches WHERE data->>'state'='running'");
  const page = await b.software({ clock: true }), office = await b.screens(page);
  let asked = 0;
  page.on('request', request => { if (/\/office\/batches\/bat_/.test(request.url())) asked++; });
  await press(office, 'Send to many');
  await press(office, 'Rent letter');
  await office.getByText('The documents are going out now.').waitFor();
  const pass = async (seconds: number) => { for (let n = 0; n < seconds; n += 10) { await page.clock.runFor(10_000); await new Promise(resolve => setTimeout(resolve, 60)); } };
  const first = asked;
  await pass(120);
  expect(asked - first).toBeGreaterThan(5);
  await pass(240);
  const quiet = asked;
  await pass(600);
  expect(asked).toBe(quiet);
  // Somebody who comes back sees the newest state.
  await page.keyboard.press('Shift');
  await office.getByRole('heading', { name: 'Rent letter' }).click();
  await pass(20);
  expect(asked).toBeGreaterThan(quiet);
  await page.close();
});
