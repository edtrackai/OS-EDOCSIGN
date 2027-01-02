import type { Frame } from 'playwright-core';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { databaseUrl } from '../../store/__tests__/database.js';
import { until } from '../../__tests__/integration-fixture.js';
import { signFromLink } from '../../../examples/outside-client/client.mjs';
import { officeBrowser } from './browser-fixture.js';
import { words } from './fixture.js';

// A manager says what changes from one document to the next, and a sender only fills that in.
let b: Awaited<ReturnType<typeof officeBrowser>>;
beforeAll(async () => { if (databaseUrl) b = await officeBrowser(); }, 60_000);
afterAll(async () => { await b?.close(); }, 30_000);
const check = (name: string, run: () => Promise<void>) => test.skipIf(!databaseUrl)(name, async () => {
  b.state.problems.length = 0;
  try { await run(); } catch (error) { await b.failed(name.replace(/\W+/g, '-').slice(0, 40)); throw error; }
}, 60_000);
const eve = { person: { id: 'eve', name: 'Eve Manager', email: 'eve@example.com' }, role: 'manager' as const };
const ann = { person: { id: 'ann', name: 'Ann Sender', email: 'ann@example.com' } };
async function screens(user: typeof eve | typeof ann) {
  b.state.user = user;
  const page = await b.software();
  return { page, office: await b.screens(page) };
}
const press = (office: Frame, name: string | RegExp) => office.getByRole('button', { name, exact: typeof name === 'string' }).click();
const box = (office: Frame, name: string) => office.getByRole('group', { name, exact: true });
/** Adds a box to the page and moves it to exact points. */
async function place(office: Frame, label: string, at: { x: number; y: number; width?: number; height?: number }) {
  const add = office.getByRole('button', { name: 'Add box to this page' });
  await until(async () => await add.isEnabled() || undefined);
  await office.getByRole('combobox', { name: /^Who signs/ }).selectOption({ label });
  await add.click();
  await move(office, at);
}
async function move(office: Frame, at: { x: number; y: number; width?: number; height?: number }) {
  for (const [name, value] of [['Left', at.x], ['Top', at.y], ['Width', at.width], ['Height', at.height]] as const) if (value !== undefined) {
    await office.getByLabel(name + ' (points)').fill(String(value));
    await office.getByLabel(name + ' (points)').press('Tab');
  }
}
async function lease() {
  const pdf = await PDFDocument.create(), font = await pdf.embedFont(StandardFonts.Helvetica), page = pdf.addPage([595, 842]);
  for (const [word, y] of [['Address', 100], ['First day', 140], ['Rent', 180]] as const) {
    page.drawText(word, { x: 40, y: 842 - y, size: 12, font });
    page.drawText('.'.repeat(70), { x: 140, y: 842 - y, size: 12, font });
  }
  return { name: 'Flat lease.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await pdf.save()) };
}
const newest = async (title: string) => (await b.client.listRequests()).data.find(request => request.title === title && request.status !== 'voided')!;

check('a manager places blanks beside the signature box, and the service keeps them off the words', async () => {
  const { page, office } = await screens(eve);
  await press(office, 'Templates');
  await press(office, 'Make a template');
  await office.getByLabel('PDF file, up to 20 MB').setInputFiles(await lease());
  await box(office, 'Role 1').getByLabel('What this person is').fill('Tenant');
  for (const [index, [label, kind, required]] of ([['Address of the flat', 'text', true], ['First day', 'date', true], ['Rent each month', 'money', true], ['Anything else', 'lines', false]] as const).entries()) {
    await press(office, 'Add a blank');
    const blank = box(office, 'Blank ' + (index + 1));
    if (index === 1) {
      await press(office, 'Next: where they sign');
      await office.getByText('Say what is filled in at blank 2').waitFor();
    }
    await blank.getByLabel('What is filled in here').fill(label);
    await blank.getByLabel('Kind').selectOption(kind);
    expect(await blank.getByLabel('Printed in front of the amount').isVisible()).toBe(kind === 'money');
    if (kind === 'money') await blank.getByLabel('Printed in front of the amount').fill('£');
    if (!required) await blank.getByLabel('It has to be filled in').uncheck();
  }
  await press(office, 'Add a blank');
  await press(office, 'Remove blank 5');
  await b.shot(page, 'b1-blanks');
  await press(office, 'Next: where they sign');
  await press(office, 'Put boxes on the document');
  await place(office, 'Tenant', { x: 40, y: 700 });
  // A blank has only one kind of box.
  await place(office, 'Address of the flat', { x: 30, y: 86, width: 300 });
  expect(await office.getByLabel('Box type').isVisible()).toBe(false);
  await press(office, 'Save boxes');
  await office.getByText('Add a box for First day, Rent each month, Anything else.').waitFor();
  await place(office, 'First day', { x: 140, y: 126 });
  await place(office, 'Rent each month', { x: 140, y: 166 });
  // Leaving and coming back keeps what was placed.
  await press(office, 'Back');
  await press(office, 'Put boxes on the document');
  await place(office, 'Anything else', { x: 40, y: 220, width: 400, height: 80 });
  await b.shot(page, 'b2-boxes');
  await press(office, 'Save boxes');
  await office.getByText('Rent each month: an amount of money in £, has to be filled in – page 1').waitFor();
  await office.getByText('Anything else: text with several lines, can stay empty – page 1').waitFor();
  await press(office, 'Save the template');
  await office.getByText('covers words on page 1: “Address”').waitFor();
  await press(office, 'Change where they sign');
  await press(office, 'Put boxes on the document');
  const list = office.getByLabel('Choose a box to edit');
  await list.selectOption({ label: (await list.locator('option', { hasText: 'Address of the flat' }).textContent())! });
  await move(office, { x: 140, y: 86 });
  await press(office, 'Save boxes');
  await b.shot(page, 'b3-check');
  await press(office, 'Save the template');
  await office.getByText('Saved as version 1.').waitFor();
  const [{ id }] = await b.client.listTemplates() as unknown as [{ id: string }];
  const { blanks, placement } = await b.client.getTemplate(id);
  expect(placement).toMatchObject({ mode: 'fields', fields: [{ signer: 'tenant', type: 'signature', x: 40, y: 700 }] });
  expect(blanks!.map(({ boxes, ...blank }) => [blank, boxes.length])).toEqual([
    [{ key: 'address_of_the_flat', label: 'Address of the flat', kind: 'text', required: true, size: 11 }, 1],
    [{ key: 'first_day', label: 'First day', kind: 'date', required: true, size: 11 }, 1],
    [{ key: 'rent_each_month', label: 'Rent each month', kind: 'money', required: true, size: 11, symbol: '£' }, 1],
    [{ key: 'anything_else', label: 'Anything else', kind: 'lines', required: false, size: 11 }, 1]]);
});

check('a sender fills in the blanks, sees the finished PDF, corrects it and sends it', async () => {
  const { page, office } = await screens(ann);
  await press(office, 'New document');
  await office.getByLabel('From a template').selectOption({ label: 'Flat lease' });
  await press(office, 'Use this template');
  await box(office, 'Person 1: Tenant').getByLabel('Full name').fill('Ben Tenant');
  await box(office, 'Person 1: Tenant').getByLabel('Email address').fill('blank-ben@example.com');
  await office.getByLabel('Title').fill('Lease for 4 Main Street');
  await press(office, 'Next: check and send');
  await office.getByText('Address of the flat has to be filled in.').waitFor();
  await office.getByLabel('Address of the flat').fill('A flat with a name that is so long that no box on this page could ever have the room for it');
  await press(office, 'Next: check and send');
  await office.getByText('First day: Choose a date.').waitFor();
  await office.getByLabel('First day').fill('2027-02-01');
  await office.getByLabel('Rent each month, in £').fill('1,250');
  // Looking at something else keeps what was typed.
  await press(office, 'Documents');
  await press(office, 'New document');
  expect(await office.getByLabel('First day').inputValue()).toBe('2027-02-01');
  await press(office, 'Next: check and send');
  // The service decides, and the message stands at the field.
  await office.getByText('The text for Address of the flat does not fit in its place on the document. Make it shorter').waitFor();
  await office.getByLabel('Address of the flat').fill('4 Main Street 王');
  await press(office, 'Next: check and send');
  await office.getByText('Write the amount with digits only').waitFor();
  expect(await office.getByLabel('Rent each month, in £').getAttribute('aria-invalid')).toBe('true');
  await office.getByLabel('Rent each month, in £').fill('1250.50');
  await office.getByLabel('Anything else (you can leave this empty)').fill('No pets.\nNo smoking.');
  await b.shot(page, 'b4-fill');
  await press(office, 'Next: check and send');
  await office.getByText('The text for Address of the flat has letters that cannot be printed. It will appear as 4 Main Street [U+738B].').waitFor();
  await office.getByText('Read page text').click();
  const transcript = office.locator('details .transcript');
  await until(async () => (await transcript.textContent())!.includes('£1,250.50') || undefined);
  expect(await transcript.textContent()).toContain('1 February 2027');
  await b.shot(page, 'b5-check');

  await press(office, 'Change the details');
  expect([await office.getByLabel('Address of the flat').inputValue(), await office.getByLabel('Anything else (you can leave this empty)').inputValue()]).toEqual(['4 Main Street 王', 'No pets.\nNo smoking.']);
  await office.getByLabel('Address of the flat').fill('5 High Street');
  await press(office, 'Next: where they sign');
  await office.getByRole('heading', { name: 'Check and send' }).waitFor();
  await office.getByText(/^Page 1 of 1\. /).first().waitFor();
  const request = await newest('Lease for 4 Main Street');
  expect(request.template!.values).toMatchObject({ address_of_the_flat: '5 High Street', rent_each_month: '1250.50' });
  expect(request.warnings).toEqual([]);
  await office.getByRole('checkbox').check();
  await press(office, 'Send to Ben Tenant');
  await office.getByText('Sent. Each person gets an email').waitFor();
  const signing = await signFromLink(await until(() => b.f.mailbox('blank-ben@example.com')));
  expect(signing.documentSha256).toBe(request.hashes.presented);
  const text = await words(await b.client.download(request.id, 'presented'));
  for (const printed of ['5 High Street', '1 February 2027', '£1,250.50', 'No pets.', 'No smoking.']) expect(text).toContain(printed);
  expect(text).not.toContain('Main Street');
});

check('with signatures at the end only the blanks get boxes, and a filled-in draft does not become a template', async () => {
  const { office } = await screens(eve);
  await press(office, 'Templates');
  await press(office, 'Flat lease');
  await press(office, 'Change this template');
  await office.getByLabel('Name of the template').fill('Lease, signed at the end');
  await press(office, 'Next: where they sign');
  await press(office, 'Add a signature page at the end');
  await office.getByText('People sign on a page at the end.').waitFor();
  expect(await office.getByRole('combobox', { name: /^Who signs/ }).locator('option').allTextContents()).not.toContain('Tenant');
  await until(async () => await office.getByRole('button', { name: 'Save boxes' }).isEnabled() || undefined);
  await press(office, 'Save boxes');
  await press(office, 'Save the template');
  await office.getByText('Saved as version 2.').waitFor();
  const [{ id }] = await b.client.listTemplates() as unknown as [{ id: string }];
  const version = await b.client.getTemplate(id);
  expect([version.placement.mode, version.blanks!.length]).toEqual(['signature_page', 4]);
  await press(office, 'Use it for a document');
  await box(office, 'Person 1: Tenant').getByLabel('Full name').fill('Ben Tenant');
  await box(office, 'Person 1: Tenant').getByLabel('Email address').fill('blank-ben@example.com');
  await office.getByLabel('Address of the flat').fill('6 Low Street');
  await office.getByLabel('First day').fill('2027-02-01');
  await office.getByLabel('Rent each month, in £').fill('900');
  await press(office, 'Next: check and send');
  await office.getByText('On a page that is added at the end of the document.').waitFor();
  expect(await office.getByRole('button', { name: 'Save as template' }).count()).toBe(0);
  // Another PDF has no places for the texts, so they are not asked for.
  await press(office, 'Change the details');
  await office.getByLabel('PDF file, up to 20 MB').setInputFiles(b.pdf);
  await office.getByLabel('Address of the flat').waitFor({ state: 'hidden' });
  await press(office, 'Next: where they sign');
  await office.getByRole('heading', { name: 'Where do they sign?' }).waitFor();
  const plain = (await b.client.listRequests()).data[0]!;
  expect(plain).not.toHaveProperty('template');
});
