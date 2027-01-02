import type { Frame, Page } from 'playwright-core';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { databaseUrl } from '../../store/__tests__/database.js';
import { until } from '../../__tests__/integration-fixture.js';
import { SENDER_CONFIRMATION, type PlacementInput } from '../../contract/index.js';
import { officeBrowser } from './browser-fixture.js';

// What signers fill in themselves: a sender asks for it, and a signer gives it on a phone.
let b: Awaited<ReturnType<typeof officeBrowser>>;
beforeAll(async () => { if (databaseUrl) b = await officeBrowser(); }, 60_000);
afterAll(async () => { await b?.close(); }, 30_000);
const check = (name: string, run: () => Promise<void>, expected: RegExp[] = []) => test.skipIf(!databaseUrl)(name, async () => {
  b.state.problems.length = 0;
  try { await run(); } catch (error) { await b.failed('boxes-' + name.replace(/\W+/g, '-').slice(0, 40)); throw error; }
  expect(b.state.problems.filter(problem => !expected.some(each => each.test(problem)))).toEqual([]);
}, 90_000);
const press = (on: Frame | Page, name: string) => on.getByRole('button', { name, exact: true }).click();
const senderConfirmation = { version: SENDER_CONFIRMATION.version, accepted: true as const, confirmedBy: 'S' };

async function lease() {
  const pdf = await PDFDocument.create(), font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let n = 1; n <= 3; n++) {
    const page = pdf.addPage([595, 842]);
    page.drawText('Lease, page ' + n, { x: 40, y: 790, size: 14, font });
    if (n === 1) for (const [word, y] of [['Pets in the flat', 150], ['Moving in on', 200], ['Deposit', 250], ['I have read the house rules', 300]] as const) page.drawText(word, { x: 40, y: 842 - y, size: 11, font });
  }
  return Buffer.from(await pdf.save());
}
async function place(on: Frame | Page, type: string, at: Record<string, number>, ask: Record<string, string> = {}) {
  const add = on.getByRole('button', { name: 'Add box to this page' });
  await until(async () => await add.isEnabled() || undefined);
  await on.getByLabel('Box type').selectOption({ label: type });
  await add.click();
  for (const [label, value] of Object.entries(ask)) await on.getByLabel(label).fill(value);
  for (const [name, value] of Object.entries(at)) {
    await on.getByLabel(name + ' (points)').fill(String(value));
    await on.getByLabel(name + ' (points)').press('Tab');
  }
}
const question = 'What do you ask?';
/** The signer's page on a phone, or wider. */
async function signer(link: string, width = 390) {
  const page = await b.browser.newPage({ viewport: { width, height: 800 }, acceptDownloads: false });
  page.setDefaultTimeout(8_000);
  page.on('pageerror', error => b.state.problems.push('error: ' + error.message));
  page.on('console', message => { if (message.type() === 'error') b.state.problems.push(message.text()); });
  await page.goto(link);
  await page.getByText(/^Page 1 of 3\. /).waitFor();
  return page;
}
async function readAll(page: Page) {
  await press(page, 'More');
  for (let n = 1; n <= 3; n++) {
    await page.getByRole('spinbutton', { name: 'Page number' }).first().fill(String(n));
    await page.getByRole('button', { name: 'Go to page' }).first().click();
    await until(async () => await page.getByText(`Page ${n} of 3. `).count() || undefined);
    const readable = page.getByRole('button', { name: 'Make text readable' });
    await until(async () => {
      if (await page.getByText(`Page ${n} of 3. ${3 - n} unread.`).count()) return true;
      if (await readable.isVisible() && await readable.getAttribute('aria-disabled') === 'false') await readable.click();
      return undefined;
    });
  }
}
/** A field, and not the button beside it with the same name. */
const field = (page: Page, label: string) => page.locator('input, textarea').and(page.getByLabel(label));
type Shown = { getBoundingClientRect(): { y: number } };
const printed = (page: Page) => page.locator('.printed text').allTextContents();
const noSidewaysScroll = async (page: Page) => expect(await page.evaluate('document.documentElement.scrollWidth <= document.documentElement.clientWidth')).toBe(true);

check('a sender asks for answers, and a signer gives them on a phone', async () => {
  const page = await b.software(), office = await b.screens(page);
  await press(office, 'New document');
  await office.getByLabel('PDF file, up to 20 MB').setInputFiles({ name: 'Lease.pdf', mimeType: 'application/pdf', buffer: await lease() });
  await b.fill(office, ['Ada Signer', 'boxes-ada@example.com']);
  await press(office, 'Next: where they sign');
  await press(office, 'Put boxes on the document');
  await place(office, 'Signature', { Left: 40, Top: 700 });
  await place(office, 'Initials, typed by them once', { Left: 500, Top: 790 });
  await press(office, 'Copy to every page');
  await office.getByText('Copied to 2 pages.').waitFor();
  await place(office, 'One line of text, filled in by them', { Left: 180, Top: 136 });
  await press(office, 'Save boxes');
  await office.getByText('Say what you ask in box 5').waitFor();
  // The cursor is there with the message. If it came later, letters typed in another field could land in this one.
  expect(await office.getByLabel(question).evaluate((node: any) => node === node.ownerDocument.activeElement)).toBe(true);
  await office.getByLabel(question).fill('Which pets do you have?');
  await office.getByLabel('Longest text, in letters').fill('40');
  // The same answer can stand in more places.
  await press(office, 'Same answer in another place');
  for (const [name, value] of [['Left', 180], ['Top', 420]] as const) { await office.getByLabel(name + ' (points)').fill(String(value)); await office.getByLabel(name + ' (points)').press('Tab'); }
  expect(await office.getByLabel(question).inputValue()).toBe('Which pets do you have?');
  await place(office, 'A date, filled in by them', { Left: 180, Top: 186 }, { [question]: 'When do you move in?' });
  await place(office, 'An amount of money, filled in by them', { Left: 180, Top: 236 }, { [question]: 'Deposit you have paid', 'Sign in front of the amount': '£' });
  await office.getByLabel('Has to be filled in').uncheck();
  await place(office, 'Tick box', { Left: 200, Top: 288 }, { [question]: 'I have read the house rules' });
  await office.getByLabel('Has to be ticked').check();
  await b.shot(page, 'boxes-1-office-place');
  await press(office, 'Save boxes');
  await office.getByRole('heading', { name: 'Check and send' }).waitFor();
  await office.getByText('Ada Signer fills in “Which pets do you have?” – one line of text, has to be filled in, page 1').waitFor();
  await office.getByText('Ada Signer fills in “Deposit you have paid” – an amount of money in £, can stay empty, page 1').waitFor();
  // A page for the signatures would take the questions away, so it is not offered as if nothing happened.
  await press(office, 'Change where they sign');
  await press(office, 'Add a signature page at the end');
  await office.getByText('so they also sign in boxes').waitFor();
  await press(office, 'Put boxes on the document');
  await office.getByRole('button', { name: 'Save boxes' }).waitFor();
  expect(await office.getByLabel('Choose a box to edit').locator('option').count()).toBe(10);
  await press(office, 'Back without saving');
  await office.getByText(/^Page 1 of 3\. /).waitFor();
  await b.shot(page, 'boxes-2-office-check');
  await readAll(office as unknown as Page);
  await office.getByRole('checkbox').check();
  await press(office, 'Send to Ada Signer');
  await office.getByText('Sent. Each person gets an email').waitFor();
  const { id } = (await b.client.listRequests()).data.find(request => request.title === 'Lease')!;
  const made = (await b.client.getRequest(id)).placement;
  expect(made.mode === 'fields' && made.inputs!.map(({ key, kind, required, maxLength, symbol, boxes }) => [key, kind, required, maxLength, symbol, boxes.length])).toEqual([
    ['which_pets_do_you_have', 'text', true, 40, undefined, 2], ['when_do_you_move_in', 'date', true, undefined, undefined, 1], ['deposit_you_have_paid', 'money', false, undefined, '£', 1], ['i_have_read_the_house_rules', 'checkbox', true, undefined, undefined, 1]]);

  // On a phone.
  const phone = await signer(await until(() => b.f.mailbox('boxes-ada@example.com')));
  // Who will see it stands before the questions, and the questions before the signature.
  // All in one step, because the page can still scroll.
  const parts = await Promise.all([phone.getByText('Before you start: every signer and the sender get the finished PDF'), phone.getByRole('textbox', { name: 'Which pets do you have?' }), phone.getByRole('heading', { name: 'Your signature' })].map(each => each.elementHandle()));
  const tops = await phone.evaluate((parts: unknown[]) => parts.map(part => (part as Shown).getBoundingClientRect().y), parts);
  expect(tops).toEqual([...tops].sort((one, two) => one - two));
  expect(await phone.getByRole('checkbox', { name: 'I have read the house rules' }).isChecked()).toBe(false);
  expect(await field(phone, 'Your initials').inputValue()).toBe('AS');
  await until(async () => (await printed(phone)).includes('AS') || undefined);
  const pets = phone.getByRole('textbox', { name: 'Which pets do you have?' });
  await pets.fill('Two cats and one dog that is rather large');
  await phone.getByText('can have at most 40 letters. This has 41.').waitFor();
  await pets.fill('W'.repeat(40)); await pets.press('Tab');
  // The service decides what fits, the message names the box, and nothing typed is lost.
  await phone.getByText('The text for “Which pets do you have?” does not fit in its place on the document. Make it shorter').waitFor();
  expect([await pets.inputValue(), await pets.getAttribute('aria-invalid'), await printed(phone)]).toEqual(['W'.repeat(40), 'true', ['AS']]);
  await b.shot(phone, 'boxes-3-phone-refused');
  await pets.fill('Two cats 王'); await pets.press('Tab');
  await phone.getByText('Printed as: Two cats [U+738B]').waitFor();
  await field(phone, 'When do you move in?').fill('2027-02-01');
  await field(phone, 'Deposit you have paid, in £').fill('1,250');
  await field(phone, 'Deposit you have paid, in £').press('Tab');
  await phone.getByText('Write the amount with digits only').waitFor();
  // Everything is still there after a reload, and the questions are asked again in full.
  await phone.reload();
  await phone.getByText(/^Page 1 of 3\. /).waitFor();
  expect([await pets.inputValue(), await field(phone, 'When do you move in?').inputValue(), await field(phone, 'Deposit you have paid, in £').inputValue()]).toEqual(['Two cats 王', '2027-02-01', '1,250']);
  await phone.getByText('Write the amount with digits only').waitFor();
  expect(await phone.evaluate('localStorage.length')).toBe(0);
  await field(phone, 'Deposit you have paid, in £').fill('1250.5');
  await phone.getByRole('checkbox', { name: 'I have read the house rules' }).check();
  await until(async () => (await printed(phone)).length === 5 || undefined);
  expect((await printed(phone)).sort()).toEqual(['1 February 2027', 'AS', 'Two cats [U+738B]', 'Two cats [U+738B]', '£1,250.50']);
  // Each text stands inside its box on the screen, as it will on the page.
  const wrong = await phone.evaluate(`(() => {
    const boxes = [...document.querySelectorAll('.box')].map(each => each.getBoundingClientRect());
    return [...document.querySelectorAll('.printed text')].filter(text => { const at = text.getBoundingClientRect(); return !boxes.some(box => at.left >= box.left - 2 && at.right <= box.right + 2 && at.bottom <= box.bottom + 3 && at.top >= box.top - 3); }).length;
  })()`);
  expect(wrong).toBe(0);
  expect(await phone.locator('.printed path').count()).toBe(1);
  await noSidewaysScroll(phone);
  const shown = await phone.locator('.printed text').evaluateAll(nodes => nodes.map(node => [node.textContent, ...['x', 'y'].map(name => Math.round(Number(node.getAttribute(name))))].join(' ')));
  if (process.env.OFFICE_SCREENSHOTS) await phone.locator('.page').screenshot({ path: process.env.OFFICE_SCREENSHOTS + '/boxes-4a-phone-page.png' });
  await phone.getByRole('button', { name: 'Show on the page: Your initials' }).click();
  await readAll(phone);
  await field(phone, 'Your name').fill('Ada Signer');
  const agree = phone.getByRole('checkbox', { name: /what I filled in/ });
  await agree.check();
  // The signature stands for the answers, so after a change the signer agrees again.
  await pets.fill('Two cats'); await pets.press('Tab');
  expect(await agree.isChecked()).toBe(false);
  await agree.check();
  await until(async () => (await phone.locator('#sign-requirements').textContent()) === 'Ready to sign.' || undefined);
  await b.shot(phone, 'boxes-4-phone-filled');
  await press(phone, 'Sign document');
  await phone.getByRole('heading', { name: 'Signature recorded' }).waitFor();
  const done = await b.client.getRequest(id);
  expect(done.signers[0]).toMatchObject({ status: 'signed', answers: { which_pets_do_you_have: 'Two cats', when_do_you_move_in: '2027-02-01', deposit_you_have_paid: '1250.5', i_have_read_the_house_rules: true } });
  // The finished PDF has every text at the same place as the phone showed it.
  await until(async () => (await b.client.getRequest(id)).status === 'completed' || undefined);
  const finished = await getDocument({ data: await b.client.download(id, 'sealed') }).promise, first = await finished.getPage(1);
  const onPage = (await first.getTextContent()).items.flatMap(item => 'str' in item ? [[item.str, Math.round(item.transform[4]), Math.round(842 - item.transform[5])].join(' ')] : []);
  for (const text of shown) expect(onPage).toContain(text.replace(' [U+738B]', ''));
  // Nothing stays in the tab once it is signed.
  expect(await phone.evaluate('JSON.stringify({ ...sessionStorage })')).not.toContain('Two cats');
}, [/status of 400/]);

const sign = (signer: string, y: number) => ({ signer, type: 'signature' as const, page: 1, x: 40, y, width: 120, height: 40 });
const asked: PlacementInput = { mode: 'fields', fields: [sign('a', 600), sign('b', 660), sign('c', 720)], inputs: [
  { signer: 'a', key: 'pets', label: 'Pets', kind: 'lines', required: true, size: 11, boxes: [{ page: 1, x: 180, y: 130, width: 200, height: 40 }] },
  { signer: 'a', key: 'rules', label: 'House rules read', kind: 'checkbox', required: false, size: 11, boxes: [{ page: 1, x: 200, y: 288, width: 14, height: 14 }] },
  { signer: 'b', key: 'keys', label: 'Keys handed over', kind: 'text', required: false, size: 11, boxes: [{ page: 1, x: 180, y: 340, width: 200, height: 20 }] },
  { signer: 'c', key: 'witness', label: 'Your job', kind: 'text', required: true, size: 11, boxes: [{ page: 1, x: 180, y: 400, width: 200, height: 20 }] }] };
const people = [{ key: 'a', name: 'Ann First', email: 'boxes-first@example.com', order: 1 }, { key: 'b', name: 'Ben Second', email: 'boxes-second@example.com', order: 2 }, { key: 'c', name: 'Cat Second', email: 'boxes-third@example.com', order: 2 }];

check('a later signer sees what was filled in before, and nothing of people who sign at the same time', async () => {
  const document = await b.client.uploadPdf(await lease(), 'lease.pdf');
  if (asked.mode !== 'fields') throw Error('Boxes are needed here');
  // The same answer and the same initials on more pages.
  const inputs = asked.inputs!.map((input, index) => index ? input : { ...input, boxes: [1, 3].map(page => ({ ...input.boxes[0]!, page })) });
  const initials = [1, 2, 3].map(page => ({ signer: 'a', type: 'initials' as const, page, x: 500, y: 790, width: 60, height: 20 }));
  const request = await b.client.createRequest({ documentId: document.id, title: 'In order', senderName: 'S', signers: people, placement: { ...asked, fields: [...asked.fields, ...initials], inputs } as never, senderConfirmation });
  const first = await signer(await until(() => b.f.mailbox('boxes-first@example.com')), 1000);
  const pets = first.getByRole('textbox', { name: 'Pets' });
  await pets.fill('Signed by the bank.\nTwo cats'); await pets.press('Tab');
  await first.getByText('All 11 boxes').click();
  await first.getByText(/“Keys handed over” of Ben Second$/).waitFor();
  await readAll(first);
  await field(first, 'Your name').fill('Ann First');
  await first.getByRole('checkbox', { name: /what I filled in/ }).check();
  // The connection breaks at the last check: nothing was sent, and everything is still here.
  await first.route('**/answers', route => route.abort());
  await press(first, 'Sign document');
  await first.getByText('Nothing was sent.').waitFor();
  expect((await b.client.getRequest(request.id)).signers[0]!.status).toBe('viewed');
  await first.unroute('**/answers');
  await press(first, 'Sign document');
  await first.getByRole('heading', { name: 'Signature recorded' }).waitFor();

  const second = await signer(await until(() => b.f.mailbox('boxes-second@example.com')), 1000);
  expect((await printed(second)).sort()).toEqual(['AF', 'Signed by the bank.', 'Two cats']);
  // In quotation marks with the name, so it never looks like a sentence of the service.
  await second.getByText('Ann First filled in “Pets” on pages 1, 3: “Signed by the bank. Two cats”').waitFor();
  await second.getByText('Ann First filled in “House rules read” on page 1: not ticked').waitFor();
  expect(await second.getByText('Ann First filled in').allTextContents()).toHaveLength(3);
  await second.getByText(/^Ann First filled in initials on pages 1, 2, 3: /).waitFor();
  // The single boxes are there for everybody who opens them.
  expect(await second.getByText(/“Your job” of Cat Second$/).isVisible()).toBe(false);
  await second.getByText('All 11 boxes').click();
  await second.getByText(/“Your job” of Cat Second$/).waitFor();
  await second.getByText('All 11 boxes').click();
  await second.getByText('Boxes of others that are still empty').waitFor();
  // What nobody has to fill in can stay empty.
  await readAll(second);
  await field(second, 'Your name').fill('Ben Second');
  await second.getByRole('checkbox', { name: /what I filled in/ }).check();
  await b.shot(second, 'boxes-5-later-signer');
  await press(second, 'Sign document');
  await second.getByRole('heading', { name: 'Signature recorded' }).waitFor();
  expect((await b.client.getRequest(request.id)).signers.map(each => each.answers)).toEqual([{ pets: 'Signed by the bank.\nTwo cats', rules: false }, { keys: '' }, undefined]);
  const third = await signer(await until(() => b.f.mailbox('boxes-third@example.com')), 1000);
  await third.getByText('Ann First filled in “Pets”').waitFor();
  expect(await third.locator('main').textContent()).not.toMatch(/Ben Second filled in|Keys handed over” of Ben Second: /);
}, [/ERR_FAILED|aborted/i]);

check('the private placing page asks the same way, and keeps unsaved questions in the tab', async () => {
  const document = await b.client.uploadPdf(await lease(), 'lease.pdf');
  const draft = await b.client.createRequest({ documentId: document.id, title: 'Placing link', senderName: 'S', signers: people.slice(0, 1), send: false, senderConfirmation } as never);
  const { url } = await b.client.createPlacementSession(draft.id);
  const page = await b.browser.newPage({ viewport: { width: 390, height: 800 } });
  page.setDefaultTimeout(8_000);
  await page.goto(url);
  await place(page, 'Signature', { Left: 40, Top: 700 });
  await place(page, 'Text with several lines, filled in by them', { Left: 180, Top: 130, Width: 30 }, { [question]: 'Pets', 'Size of the letters': '24' });
  await place(page, 'Tick box', { Left: 200, Top: 288 }, { [question]: 'House rules' });
  await page.reload();
  await page.getByText('Your draft boxes were restored from this tab.').waitFor();
  await page.getByText(/^Page 1 of 3\. /).waitFor();
  const list = page.getByLabel('Choose a box to edit');
  expect((await list.locator('option').allTextContents()).slice(1)).toEqual(['Box 1, Ann First – signature – page 1', 'Box 2, Ann First – text with several lines “Pets” – page 1', 'Box 3, Ann First – tick box “House rules” – page 1']);
  await list.selectOption('2');
  expect([await page.getByLabel(question).inputValue(), await page.getByLabel('Size of the letters').isVisible()]).toEqual(['House rules', false]);
  // The text field of one box never changes the question of another.
  await page.getByLabel(question).fill('House rules read');
  await list.selectOption('1');
  expect(await page.getByLabel(question).inputValue()).toBe('Pets');
  await page.getByLabel('Sign in front').waitFor({ state: 'hidden' });
  await b.shot(page, 'boxes-6-phone-place');
  await page.getByLabel('Size of the letters').fill('4');
  await press(page, 'Save boxes');
  await page.getByText(/Box 2, Ann First – text with several lines “Pets”, page 1, Size of the letters: /).first().waitFor();
  await page.getByLabel('Size of the letters').fill('11');
  // Somebody else saved in the meantime.
  await b.client.replacePlacement(draft.id, { mode: 'fields', fields: [sign('a', 600)] });
  await press(page, 'Save boxes');
  await page.getByRole('heading', { name: 'Boxes changed in another window' }).waitFor();
  await page.getByText(/tick box “House rules read” – page 1, left 200/).waitFor();
  await press(page, 'Keep mine and save over the new revision');
  await page.getByRole('heading', { name: 'Boxes saved' }).waitFor();
  const { placement } = await b.client.getRequest(draft.id);
  expect(placement.mode === 'fields' && placement.inputs!.map(input => [input.label, input.kind, input.size, input.key])).toEqual([['Pets', 'lines', 11, 'pets'], ['House rules read', 'checkbox', 11, 'house_rules_read']]);
  await noSidewaysScroll(page);
}, [/status of 4\d\d/]);

check('a template keeps what signers are asked for, and its form offers nothing that would lose it', async () => {
  b.state.user = { person: { id: 'eve', name: 'Eve Manager', email: 'eve@example.com' }, role: 'manager' };
  const page = await b.software(), office = await b.screens(page);
  const document = await b.client.uploadPdf(await lease(), 'lease.pdf');
  await b.client.createTemplate({ name: 'Asking lease', documentId: document.id, title: 'Asking lease', roles: [{ key: 'a', label: 'Tenant', order: 1 }],
    placement: { mode: 'fields', fields: [asked.mode === 'fields' ? asked.fields[0]! : sign('a', 1)], inputs: asked.mode === 'fields' ? asked.inputs!.slice(0, 2) : [] } } as never);
  await press(office, 'Templates');
  await press(office, 'Asking lease');
  await office.getByText('Tenant fills in “Pets” – text with several lines, has to be filled in, page 1').waitFor();
  await press(office, 'Change this template');
  await press(office, 'Next: where they sign');
  await office.getByText('Delete those boxes first if you want a signature page instead.').waitFor();
  expect(await office.getByRole('button', { name: 'Add a signature page at the end' }).count()).toBe(0);
  await press(office, 'Put boxes on the document');
  await place(office, 'Tick box', { Left: 300, Top: 288 }, { [question]: 'Garden' });
  await press(office, 'Back');
  // Boxes that were not saved stay with the template that was started.
  await press(office, 'Put boxes on the document');
  await until(async () => await office.getByRole('button', { name: 'Save boxes' }).isEnabled() || undefined);
  await press(office, 'Save boxes');
  await office.getByText('Tenant fills in “Garden” – tick box, can stay empty, page 1').waitFor();
  await press(office, 'Save the template');
  await office.getByText('Saved as version 2.').waitFor();
  const [{ id }] = (await b.client.listTemplates() as unknown as { id: string; name: string }[]).filter(each => each.name === 'Asking lease') as unknown as [{ id: string }];
  const { placement } = await b.client.getTemplate(id);
  expect(placement.mode === 'fields' && placement.inputs!.map(input => [input.signer, input.key])).toEqual([['a', 'pets'], ['a', 'rules'], ['a', 'garden']]);

  await press(office, 'Use it for a document');
  await office.getByLabel('Title').waitFor();
  expect([await office.getByRole('button', { name: 'Add another person' }).isVisible(), await office.getByLabel('Where do they sign?').count()]).toEqual([false, 0]);
  await b.shot(page, 'boxes-7-template-form');
  await office.getByLabel('Full name').fill('Ben Tenant');
  await office.getByLabel('Email address').fill('boxes-ben@example.com');
  await press(office, 'Next: check and send');
  await office.getByText('Ben Tenant fills in “Garden”').waitFor();
  // A draft with questions can become a template too, with everything it asks.
  await press(office, 'Save as template');
  await office.getByLabel('Name of the template').fill('From a draft');
  await office.getByLabel('What this person is').fill('Tenant');
  await press(office, 'Next: where they sign');
  await press(office, 'Keep the boxes as they are');
  await office.getByText('Tenant fills in “Garden”').waitFor();
});

check('boxes that touch each other stay apart on the signer’s page', async () => {
  const document = await b.client.uploadPdf(await lease(), 'lease.pdf');
  await b.client.createRequest({ documentId: document.id, title: 'Touching', senderName: 'S', signers: [{ ...people[0]!, email: 'boxes-touch@example.com' }], senderConfirmation, placement: { mode: 'fields',
    fields: [sign('a', 600), { signer: 'a', type: 'initials', page: 1, x: 380, y: 340, width: 60, height: 20 }],
    inputs: [{ signer: 'a', key: 'pets', label: 'Pets', kind: 'text', required: true, size: 11, boxes: [{ page: 1, x: 180, y: 340, width: 200, height: 20 }] }] } } as never);
  const page = await signer(await until(() => b.f.mailbox('boxes-touch@example.com')));
  const pets = page.getByRole('textbox', { name: 'Pets' });
  await pets.fill('Two    cats');
  await field(page, 'Your initials').fill('AF'); await field(page, 'Your initials').press('Tab');
  await until(async () => (await printed(page)).length === 2 || undefined);
  expect(await page.getByText('Printed as').count()).toBe(0);
  // Four spaces take as much room as in the PDF. A browser would make one of them.
  expect(await page.evaluate('[...document.querySelectorAll(\'.printed text\')].map(text => text.getNumberOfChars())')).toContain(11);
  // Only the text that is being changed goes away.
  await pets.pressSequentially('!');
  expect(await printed(page)).toEqual(['AF']);
  // A tick stands beside the first line of a long text, also on a phone.
  await field(page, 'Your name').fill('Somebody Else');
  await page.getByRole('checkbox').first().waitFor();
  // Both in one step, because the page still scrolls to the field.
  const [left, right] = await page.evaluate('[...[...document.querySelectorAll("label")].find(label => label.offsetParent && label.querySelector("input[type=checkbox] + span")).children].map(node => node.getBoundingClientRect().toJSON())') as [{ x: number; y: number; width: number }, { x: number; y: number }];
  expect(right.x).toBeGreaterThanOrEqual(left.x + left.width);
  expect(Math.abs(right.y - left.y)).toBeLessThan(20);
  await b.shot(page, 'boxes-8-phone-other-name');
});

check('boxes that were not saved are still there after the session ran out', async () => {
  b.state.user = { person: { id: 'zoe', name: 'Zoe Sender', email: 'zoe@example.com' } };
  const page = await b.software(), office = await b.screens(page);
  await b.draft(office, 'Kept boxes', 'boxes-kept@example.com');
  await press(office, 'Change where they sign');
  await press(office, 'Put boxes on the document');
  await place(office, 'Signature', { Left: 40, Top: 300 });
  await place(office, 'Tick box', { Left: 77, Top: 88 }, { [question]: 'Still here' });
  await b.client.endOfficeSessions('zoe');
  await press(office, 'Save boxes');
  await page.getByRole('button', { name: 'Open again' }).click();
  const again = await b.screens(page);
  await press(again, 'Kept boxes');
  await press(again, 'Change where they sign');
  await press(again, 'Put boxes on the document');
  await until(async () => await again.getByLabel('Choose a box to edit').locator('option').count() > 1 || undefined);
  await again.getByLabel('Choose a box to edit').selectOption('1');
  expect([await again.getByLabel(question).inputValue(), await again.getByLabel('Left (points)').inputValue()]).toEqual(['Still here', '77']);
}, [/status of 401/]);
