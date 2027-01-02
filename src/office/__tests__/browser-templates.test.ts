import { readFileSync } from 'node:fs';
import type { Frame } from 'playwright-core';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { databaseUrl } from '../../store/__tests__/database.js';
import { until } from '../../__tests__/integration-fixture.js';
import { sha256, signFromLink } from '../../../examples/outside-client/client.mjs';
import type { SignatureRequest } from '../../contract/index.js';
import { officeBrowser } from './browser-fixture.js';

// A manager sets a document up once, and everybody else only says who signs it.
let b: Awaited<ReturnType<typeof officeBrowser>>;
beforeAll(async () => { if (databaseUrl) b = await officeBrowser(); }, 60_000);
afterAll(async () => { await b?.close(); }, 30_000);
const check = (name: string, run: () => Promise<void>) => test.skipIf(!databaseUrl)(name, async () => {
  b.state.problems.length = 0;
  try { await run(); } catch (error) { await b.failed(name.replace(/\W+/g, '-').slice(0, 40)); throw error; }
}, 50_000);
const eve = { person: { id: 'eve', name: 'Eve Manager', email: 'eve@example.com' }, role: 'manager' as const };
const ann = { person: { id: 'ann', name: 'Ann Sender', email: 'ann@example.com' } };
async function screens(user: typeof eve | typeof ann, options = {}) {
  b.state.user = user;
  const page = await b.software(options);
  return { page, office: await b.screens(page) };
}
const press = (office: Frame, name: string | RegExp) => office.getByRole('button', { name, exact: typeof name === 'string' }).click();
const box = (office: Frame, name: string) => office.getByRole('group', { name, exact: true });
const person = async (office: Frame, group: string, name: string, email: string) => {
  await box(office, group).getByLabel('Full name').fill(name);
  await box(office, group).getByLabel('Email address').fill(email);
};
/** Puts one signature box for each role, next to each other. */
async function place(office: Frame, labels: string[]) {
  const add = office.getByRole('button', { name: 'Add box to this page' });
  await until(async () => await add.isEnabled() || undefined);
  for (const label of labels) {
    await office.getByRole('combobox', { name: /^Signer/ }).selectOption({ label });
    await add.click();
  }
}
const placed = (request: SignatureRequest) => request.placement.mode === 'fields'
  ? request.placement.fields.map(field => request.signers.find(signer => signer.id === field.signerId)!.key) : request.placement.mode;
const newest = async (title: string) => (await b.client.listRequests()).data.find(request => request.title === title && request.status !== 'voided')!;
/** Up to the form with the template filled in. */
async function start(office: Frame, template: string) {
  await press(office, 'New document');
  await office.getByLabel('From a template').selectOption({ label: template });
  await press(office, 'Use this template');
  await office.getByText('This document is made from the template ' + template).waitFor();
}

check('a manager makes a template, and a sender uses it, sends it, and gets the signed file', async () => {
  const { page, office } = await screens(eve);
  await press(office, 'Templates');
  await office.getByText('No templates yet.').waitFor();
  await press(office, 'Make a template');
  await press(office, 'Next: where they sign');
  await office.getByText('Give the template a name.').waitFor();
  await office.getByLabel('PDF file, up to 20 MB').setInputFiles({ ...b.pdf, buffer: Buffer.from('not a pdf') });
  expect(await office.getByLabel('Name of the template').inputValue()).toBe('Supply agreement 2027');
  await press(office, 'Next: where they sign');
  await office.getByText('Say what person 1 is').waitFor();
  await box(office, 'Role 1').getByLabel('What this person is').fill('Landlord');
  await press(office, 'Add another role');
  const label = box(office, 'Role 2').getByLabel('What this person is');
  // The keyboard is already in the new field.
  expect(await label.evaluate((node: any) => node === node.ownerDocument.activeElement)).toBe(true);
  await label.pressSequentially('Tenant');
  await office.getByLabel('When do they get the document?').selectOption('ordered');
  await office.getByLabel('Message (you can leave this empty)').fill('Please sign by Friday.');
  await office.getByLabel('Days to sign (1 to 90)').fill('30');
  await press(office, 'Next: where they sign');
  await office.getByText(/not a readable PDF/).waitFor();
  await office.getByLabel('PDF file, up to 20 MB').setInputFiles(b.pdf);
  await office.getByLabel('Title of each document').fill('Lease agreement');
  await b.shot(page, 't1-template');
  await press(office, 'Next: where they sign');
  await press(office, 'Put boxes on the document');
  await office.getByText('Choose where each role signs.').waitFor();
  await place(office, ['Landlord']);
  // Going back to add somebody does not lose a box that was not saved yet.
  await press(office, 'Back');
  await press(office, 'Back to the details');
  expect(await office.getByLabel('Title of each document').inputValue()).toBe('Lease agreement');
  await press(office, 'Next: where they sign');
  await press(office, 'Put boxes on the document');
  await office.getByLabel('Choose a box to edit').locator('option', { hasText: 'Landlord' }).waitFor({ state: 'attached' });
  await place(office, ['Tenant']);
  await b.shot(page, 't2-boxes');
  await press(office, 'Save boxes');
  await office.getByRole('heading', { name: 'Check and save the template' }).waitFor();
  await office.getByText('Box 2: Tenant – signature, page 1').waitFor();
  await b.shot(page, 't3-check');
  await press(office, 'Save the template');
  await office.getByText('Saved as version 1.').waitFor();
  await office.getByText('Days to sign: 30').waitFor();

  const { page: sending, office: sender } = await screens(ann);
  expect(await sender.getByRole('button', { name: 'Templates' }).count()).toBe(0);
  await start(sender, 'Supply agreement 2027');
  expect([await sender.getByLabel('Title').inputValue(), await sender.getByLabel('Message (you can leave this empty)').inputValue(), await sender.getByLabel('Days to sign (1 to 90)').inputValue()]).toEqual(['Lease agreement', 'Please sign by Friday.', '30']);
  await person(sender, 'Person 1: Landlord', 'Ada Landlord', 'ada@example.com');
  await press(sender, 'Next: check and send');
  await sender.getByText('Person 2 needs a name.').waitFor();
  // The message leaves the two fields beside each other, and goes away when the field is filled in.
  const person2 = box(sender, 'Person 2: Tenant');
  const fields = await Promise.all(['Full name', 'Email address'].map(label => person2.getByLabel(label).elementHandle()));
  const [name, email] = await sender.evaluate((fields: unknown[]) => fields.map(field => (field as { getBoundingClientRect(): { y: number } }).getBoundingClientRect().y), fields);
  expect(name).toBe(email);
  await person(sender, 'Person 2: Tenant', 'Ben Tenant', 'ben@example.com');
  expect(await sender.getByText('Person 2 needs a name.').count()).toBe(0);
  await sender.getByLabel('Title').fill('Lease for 4 Main Street');
  await b.shot(sending, 't4-use');
  await press(sender, 'Next: check and send');
  await sender.getByText('Box 2: Ben Tenant – signature, page 1').waitFor();
  await sender.getByText('They sign one after another').waitFor();
  await sender.getByText(/^Page 1 of \d+\. \d+ unread/).first().waitFor();
  expect(b.f.mail).toEqual([]);
  expect(await sender.getByRole('button', { name: 'Save as template' }).count()).toBe(0);
  await sender.getByRole('checkbox').check();
  await press(sender, 'Send to 2 people');
  await sender.getByText('Sent. Each person gets an email').waitFor();
  await signFromLink(await until(() => b.f.mailbox('ada@example.com')));
  await signFromLink(await until(() => b.f.mailbox('ben@example.com')));
  const request = await newest('Lease for 4 Main Street');
  await until(async () => (await b.client.getRequest(request.id)).status === 'completed' || undefined);
  await press(sender, 'Refresh');
  const [download] = await Promise.all([sending.waitForEvent('download'), press(sender, 'Download: Signed document')]);
  expect(sha256(readFileSync(await download.path()))).toBe((await b.client.getRequest(request.id)).hashes.sealed);
  expect([request.template!.version, placed(request)]).toEqual([1, ['landlord', 'tenant']]);
  // Only the PDF that could not be read was refused.
  expect(b.state.problems).toHaveLength(process.env.OFFICE_BROWSER === 'firefox' ? 0 : 1);
});

check('a sender adds a person knowing what happens to the boxes, and gets them back in a correction', async () => {
  const { office } = await screens(ann);
  await press(office, 'New document');
  // What was typed is only replaced after a second answer.
  await office.getByLabel('Title').fill('Typed before');
  await office.getByLabel('From a template').selectOption({ label: 'Supply agreement 2027' });
  await press(office, 'Use this template');
  await office.getByText('The template replaces what you filled in').waitFor();
  expect(await office.getByLabel('Title').inputValue()).toBe('Typed before');
  await press(office, 'Use this template');
  await office.getByText('This document is made from the template').waitFor();
  await office.getByText('If you add another person, everybody signs on a page added at the end.').waitFor();
  const places = office.getByLabel('Where do they sign?');
  expect([await places.inputValue(), await places.isEnabled()]).toEqual(['boxes', true]);
  await person(office, 'Person 1: Landlord', 'Ada Landlord', 'extra-ada@example.com');
  await person(office, 'Person 2: Tenant', 'Ben Tenant', 'extra-ben@example.com');
  await press(office, 'Add another person');
  await office.getByText('Because you added somebody, everybody signs on a page added at the end.').waitFor();
  expect([await places.inputValue(), await places.isEnabled()]).toEqual(['page', false]);
  // A role of the template cannot be taken out.
  expect(await office.getByRole('button', { name: /^Remove person/ }).allTextContents()).toEqual(['Remove person 3']);
  await press(office, 'Remove person 3');
  expect(await places.inputValue()).toBe('boxes');
  await press(office, 'Add another person');
  await person(office, 'Person 3', 'Cat Guest', 'extra-cat@example');
  await office.getByLabel('Title').fill('With a guest');
  // Looking at something else keeps what was typed.
  await press(office, 'Documents');
  await press(office, 'New document');
  await press(office, 'Next: check and send');
  await office.getByText(/Person 3, email: /).waitFor();
  await person(office, 'Person 3', 'Cat Guest', 'extra-cat@example.com');
  await press(office, 'Next: check and send');
  await office.getByText('On a page that is added at the end of the document.').waitFor();
  const first = await newest('With a guest');
  expect([placed(first), first.signers.map(signer => signer.order)]).toEqual(['signature_page', [1, 2, 3]]);

  // Without the guest it is the template again, with its boxes.
  await press(office, 'Change the details');
  await press(office, 'Remove person 3');
  await office.getByLabel('Title').fill('Without the guest');
  await press(office, 'Next: where they sign');
  await office.getByText('Box 2: Ben Tenant – signature, page 1').waitFor();
  const second = await newest('Without the guest');
  expect([placed(second), second.template]).toEqual([['landlord', 'tenant'], first.template]);
  expect((await b.client.getRequest(first.id)).status).toBe('voided');
});

check('a manager changes a template, is told when a colleague was faster, puts it away and takes it back', async () => {
  const one = (await screens(eve)).office, two = (await screens({ ...eve, person: { ...eve.person, id: 'max', name: 'Max Manager' } })).office;
  const sender = (await screens(ann)).office;
  await start(sender, 'Supply agreement 2027');
  for (const office of [one, two]) {
    await press(office, 'Templates');
    await press(office, 'Supply agreement 2027');
    await press(office, 'Change this template');
  }
  await one.getByLabel('Name of the template').fill('Lease');
  // A mix-up in the order does not mix up the boxes.
  await press(one, 'Move role 2 up');
  await press(one, 'Next: where they sign');
  await press(one, 'Keep the boxes as they are');
  await one.getByText('Box 2: Tenant – signature, page 1').waitFor();
  await press(one, 'Save the template');
  await one.getByText('Saved as version 2.').waitFor();
  await two.getByLabel('Name of the template').fill('Too late');
  await press(two, 'Next: where they sign');
  await press(two, 'Add a signature page at the end');
  await press(two, 'Save the template');
  await two.getByText('Somebody else changed this template in the meantime.').waitFor();
  await press(two, 'See the newest version');
  await two.getByRole('heading', { name: 'Lease', exact: true }).waitFor();
  expect(await two.getByText('Version: 2, saved').count()).toBe(1);

  // The sender still has the version they chose, with its boxes.
  await person(sender, 'Person 1: Landlord', 'Ada Landlord', 'old-ada@example.com');
  await person(sender, 'Person 2: Tenant', 'Ben Tenant', 'old-ben@example.com');
  await sender.getByLabel('Title').fill('Earlier version');
  await press(sender, 'Next: check and send');
  await sender.getByText('Box 1: Ada Landlord').waitFor();
  expect((await newest('Earlier version')).template!.version).toBe(1);

  await start(sender, 'Lease');
  await press(two, 'Put it away');
  await press(two, 'Keep it');
  await press(two, 'Put it away');
  await press(two, 'Yes, put it away');
  await two.getByText('The template was put away.').waitFor();
  await person(sender, 'Person 1: Tenant', 'Ben Tenant', 'late-ben@example.com');
  await person(sender, 'Person 2: Landlord', 'Ada Landlord', 'late-ada@example.com');
  await press(sender, 'Next: check and send');
  await sender.getByText('This template was put away.').waitFor();
  expect(await box(sender, 'Person 1: Tenant').getByLabel('Full name').inputValue()).toBe('Ben Tenant');
  await press(sender, 'Start without a template');
  await sender.getByLabel('PDF file, up to 20 MB').waitFor();
  await sender.waitForTimeout(400);
  expect(await sender.getByLabel('From a template').count()).toBe(0);
  await press(two, 'Take it back');
  await two.getByText('The template can be used again.').waitFor();
  await start(sender, 'Lease');
});

check('a manager saves a draft as a template without the names of the people', async () => {
  const sender = (await screens(ann)).office;
  const draft = await b.draft(sender, 'For Ada only', 'private-ada@example.com');
  await b.client.replacePlacement(draft.id, { mode: 'fields', fields: [{ signer: 'person1', type: 'signature', page: 1, x: 40, y: 60, width: 160, height: 50 }, { signer: 'person1', type: 'name', page: 1, x: 40, y: 120, width: 60, height: 12 }] });
  const { page, office } = await screens(eve, { width: 390 });
  await press(office, 'For Ada only');
  await press(office, 'Save as template');
  await office.getByText('In the draft this is Ada Signer. The template does not keep that name.').waitFor();
  await office.getByText('Check these two: they come from the draft and may contain names.').waitFor();
  expect(await office.evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth')).toBeLessThanOrEqual(0);
  await b.shot(page, 't5-phone');
  await office.getByLabel('Name of the template').fill('From a draft');
  await office.getByLabel('Title of each document').fill('For one person');
  await box(office, 'Role 1').getByLabel('What this person is').fill('Buyer');
  await press(office, 'Next: where they sign');
  await press(office, 'Keep the boxes as they are');
  await office.getByText('Box 2: Buyer – name, page 1').waitFor();
  await press(office, 'Save the template');
  await office.getByText('Saved as version 1.').waitFor();
  expect(await office.locator('body').innerText()).not.toContain('Ada');

  // A name that is too long for its box is explained beside the name, with a way out.
  await press(office, 'Use it for a document');
  await person(office, 'Person 1: Buyer', 'Maximiliana Alexandrina von Hohenstein-Langenburg zu Waldeck', 'max@example.com');
  await press(office, 'Next: check and send');
  await office.getByText('This name is too long for its box.').waitFor();
  expect(await office.getByLabel('Full name').getAttribute('aria-invalid')).toBe('true');
  await office.getByLabel('Where do they sign?').selectOption('page');
  await press(office, 'Next: check and send');
  await office.getByText('On a page that is added at the end of the document.').waitFor();
  const made = await newest('For one person');
  expect([placed(made), made.signers.map(signer => signer.key)]).toEqual(['signature_page', ['person1']]);
});

check('another PDF for a template has to be looked at again, and unfinished work is still there', async () => {
  const { page, office } = await screens(eve);
  await press(office, 'Templates');
  await press(office, 'From a draft');
  await press(office, 'Change this template');
  await office.getByLabel('PDF file, up to 20 MB').setInputFiles({ ...b.pdf, name: 'new.pdf' });
  await office.getByLabel('Title of each document').fill('Changed title');
  await press(office, 'Templates');
  await press(office, 'From a draft');
  await press(office, 'Change this template');
  await office.getByText('What you started is still here.').waitFor();
  expect(await office.getByLabel('Title of each document').inputValue()).toBe('Changed title');
  await press(office, 'Next: where they sign');
  await office.getByRole('button', { name: 'Put boxes on the document' }).waitFor();
  expect(await office.getByRole('button', { name: 'Keep the boxes as they are' }).count()).toBe(0);
  await press(office, 'Put boxes on the document');
  await until(async () => await office.locator('.page .box').count() === 2 || undefined);
  await press(office, 'Save boxes');
  // The answer is lost, and the second try gives the same version instead of another one.
  let lost = 0;
  await page.route(/\/versions$/, async route => { await route.fetch(); if (!lost++) await route.abort(); else await route.continue(); });
  await press(office, 'Save the template');
  await office.getByText('The connection was lost.').waitFor();
  await press(office, 'Save the template');
  await office.getByText('Saved as version 2.').waitFor();
  await office.getByText('PDF file: new.pdf').waitFor();
  // Somebody who starts again gets what was saved.
  await press(office, 'Change this template');
  await office.getByLabel('Title of each document').fill('Not this');
  await press(office, 'Documents');
  await press(office, 'Templates');
  await press(office, 'From a draft');
  await press(office, 'Change this template');
  await press(office, 'Start again');
  expect(await office.getByLabel('Title of each document').inputValue()).toBe('Changed title');
});
