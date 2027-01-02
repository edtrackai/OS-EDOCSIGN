import { afterAll, beforeAll, expect, test } from 'vitest';
import type { Page } from 'playwright-core';
import { until } from '../../__tests__/integration-fixture.js';
import { SENDER_CONFIRMATION } from '../../contract/index.js';
import { createLanguages } from '../../languages/languages.js';
import { made, makeFolder, statements, texts, type Made } from '../../languages/__tests__/made.js';
import { databaseUrl } from '../../store/__tests__/database.js';
import { officeBrowser } from './browser-fixture.js';

// Two languages that only exist here. Every text has a mark and is far longer than in English. Romanian is a draft, and lacks a few texts.
const lacking = /^(?:signing\.sign|reading\.more|errors\.link_invalid)\n(?: .*\n)+/gm;
const long = (code: Made) => texts(code, code === 'ro' ? 'draft' : undefined).replace(/^( {2}(?!English)\w+: ż-\w\w )(.*)$/gm, '$1$2 Donaudampfschifffahrt');
let b: Awaited<ReturnType<typeof officeBrowser>>;
beforeAll(async () => {
  if (!databaseUrl) return;
  const folder = makeFolder({ 'pl.txt': long('pl'), 'statements/pl.1.txt': statements('pl'), 'ro.txt': long('ro').replace(lacking, ''), 'statements/ro.1.txt': statements('ro') });
  b = await officeBrowser(createLanguages(['pl', 'ro'], true, { warn() {} }, folder));
  const page = await b.software(); await b.screens(page); await page.close();
}, 60_000);
afterAll(async () => { await b?.close(); }, 30_000);
const check = (name: string, run: () => Promise<void>, expected?: RegExp) => test.skipIf(!databaseUrl)(name, async () => {
  b.state.problems.length = 0;
  try { await run(); expect(b.state.problems.filter(problem => !expected?.test(problem))).toEqual([]); } catch (error) { await b.failed('languages-' + name.replace(/\W+/g, '-').slice(0, 40)); throw error; }
}, 60_000);

const box = (x: number, y: number, width: number, height: number) => ({ page: 1, x, y, width, height });
let count = 0;
async function invite(language?: string, other = false, money = false) {
  const document = await b.client.uploadPdf(b.pdf.buffer, 'agreement.pdf'), email = `person-${++count}@example.com`;
  const { id } = await b.client.createRequest({ documentId: document.id, title: 'Mietvertrag', message: 'Bitte lesen.', senderName: 'Example Ltd', senderConfirmation: { version: SENDER_CONFIRMATION.version, accepted: true, confirmedBy: 'S' },
    signers: [{ key: 'a', name: 'Ada Signer', email, order: 1, ...(language ? { language } : {}) }, ...(other ? [{ key: 'b', name: 'Ben Signer', email: 'other-' + email, order: 2 }] : [])],
    placement: { mode: 'fields', fields: [{ signer: 'a', type: 'signature', ...box(50, 600, 180, 50) }, ...(other ? [{ signer: 'b', type: 'signature' as const, ...box(300, 600, 180, 50) }] : [])],
      inputs: [{ signer: 'a', key: 'pets', label: 'Haustiere?', kind: 'text', required: true, size: 10.5, boxes: [box(50, 500, 300, 18)] }, { signer: 'a', key: 'rules', label: 'Hausordnung gelesen', kind: 'checkbox', required: true, size: 10.5, boxes: [box(50, 560, 14, 14)] },
        ...(money ? [{ signer: 'a', key: 'rent', label: 'Miete', kind: 'money', symbol: '£', required: true, size: 10.5, boxes: [box(50, 530, 120, 18)] }] : [])] } } as never);
  return { id, link: await until(() => b.f.mailbox(email)) };
}
async function visit(link: string, { width = 1280, browser = 'en-GB', dark = false } = {}) {
  const context = await b.browser.newContext({ viewport: { width, height: 800 }, locale: browser, colorScheme: dark ? 'dark' : 'light' }), page = await context.newPage();
  page.setDefaultTimeout(8_000);
  page.on('pageerror', error => b.state.problems.push('error: ' + error.message));
  page.on('console', message => { if (message.type() === 'error') b.state.problems.push(message.text()); });
  await page.goto(link);
  return page;
}
const signer = async (id: string) => (await b.client.getRequest(id)).signers[0]!;
const choices = (page: Page) => page.locator('#languages .choices button');
const spoken = (page: Page) => page.evaluate('document.documentElement.lang');
/** Waits for the page of the document. On a narrow screen it only counts as read when its letters are made larger. */
async function read(page: Page, mark = '') {
  const place = (left: string) => page.locator('.reading p[role=status]').first().filter({ hasText: new RegExp(`^${mark}Page 1 of 1\\. ${left} unread`) }).waitFor();
  await place('[01]');
  const larger = page.locator('.offers button').nth(1);
  if (await larger.isVisible()) await larger.click();
  await place('0');
}
/** Every text of the page itself on the screen: no names, no questions and nothing that the sender wrote. */
const ownTexts = `[...document.querySelectorAll('main *')].filter(node => !node.closest('#languages .choices, #languages .offer, [lang=""], .box, .printed, .transcript') && node.getClientRects().length)
  .flatMap(node => [...node.childNodes].filter(each => each.nodeType === 3 && each.data.trim()).map(each => each.data.trim()).concat(node.getAttribute('aria-label') ?? []))`;
const nameField = (page: Page, prefix = '') => page.getByRole('textbox', { name: prefix + 'Your name' });
const fillIn = async (page: Page, prefix = '') => {
  await page.getByLabel('Haustiere?', { exact: true }).fill('Zwei Katzen');
  await page.getByRole('checkbox', { name: 'Hausordnung gelesen' }).check();
  await nameField(page, prefix).fill('Ada Other');
};
const ticks = (page: Page) => page.evaluate(`[...document.querySelectorAll('input[type=checkbox]')].filter(one => one.getClientRects().length).map(one => one.checked)`);
const sideways = (page: Page) => page.evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth');

for (const width of [320, 1280]) check(`somebody changes the language with the keyboard alone and signs, ${width} wide`, async () => {
  const { id, link } = await invite(), page = await visit(link, { width });
  await read(page);
  expect([await spoken(page), await choices(page).allTextContents()]).toEqual(['en-GB', ['English', 'Polski', 'Română']]);
  await fillIn(page);
  for (const tick of await page.locator('input[type=checkbox]:visible').all()) await tick.check();
  expect(await ticks(page)).toEqual([true, true, true]);
  await page.getByRole('button', { name: 'Decline', exact: true }).click();
  await page.getByLabel('Reason (optional)').fill('Not yet');
  const before = await b.client.evidence(id);

  // Right above the title, which has the focus when the page opens.
  await page.locator('#heading').focus(); await page.keyboard.press('Shift+Tab'); await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Enter');
  await page.locator('#languages [role=status]').filter({ hasText: /^ż-pl This page/ }).waitFor();
  expect(await page.evaluate('[document.documentElement.lang, document.activeElement.textContent, document.activeElement.getAttribute("aria-pressed")]')).toEqual(['pl', 'Polski', 'true']);
  expect(await page.locator('#languages [role=status]').textContent()).toContain('ż-pl Your agreement is no longer ticked.');
  await read(page, 'ż-pl ');
  // Everything stays, except what somebody agreed to in other words.
  expect(await ticks(page)).toEqual([true, false, false]);
  expect([await page.getByLabel('Haustiere?', { exact: true }).inputValue(), await nameField(page, 'ż-pl ').inputValue(), await page.getByLabel('ż-pl Reason').inputValue()]).toEqual(['Zwei Katzen', 'Ada Other', 'Not yet']);
  const own = await page.evaluate(ownTexts) as string[];
  expect(own.length).toBeGreaterThan(40);
  expect(own.filter(text => !/ż-pl |^[←→]$|^1\. Ada Signer: ż-pl /.test(text))).toEqual([]);
  expect(await page.evaluate('[...document.querySelectorAll("[lang=\'\']")].map(node => [node.tagName, node.dir, node.textContent].join(" "))')).toEqual(expect.arrayContaining(['H1 auto Mietvertrag', 'P auto Bitte lesen.', 'SPAN auto Haustiere?', 'SPAN auto Hausordnung gelesen']));
  expect(await sideways(page)).toBe(0);
  await b.shot(page, 'languages-' + width);
  expect([(await signer(id)).language, await b.client.evidence(id)]).toEqual(['pl', before]);

  for (const tick of await page.locator('input[type=checkbox]:visible').all()) await tick.check();
  await page.getByRole('button', { name: /^ż-pl Sign document/ }).click();
  await page.locator('h1').filter({ hasText: /^ż-pl / }).waitFor();
  const signed = (await b.client.evidence(id)).find(({ type }) => type === 'signed')!;
  expect([signed.statement!.language, signed.statement!.text.startsWith('ż-pl I confirm'), signed.signature!.nameDifference!.language]).toEqual(['pl', true, 'pl']);

  // What happened can be read in every language, and nothing of it is kept.
  const after = JSON.stringify([await b.client.evidence(id), await signer(id)]), calls: string[] = [];
  // Only the page itself looks whether the files are ready.
  page.on('request', request => { if (!request.url().endsWith('/outcome')) calls.push(request.url()); });
  await page.getByRole('button', { name: 'English', exact: true }).click();
  await page.getByText('This page is now in English.').waitFor();
  expect([await spoken(page), /^(Signature recorded|Document completed)$/.test((await page.locator('h1').textContent())!), await page.evaluate('document.activeElement.textContent')]).toEqual(['en-GB', true, 'English']);
  // It finds out by itself that the files are ready, and then the copy without signatures is of no more use.
  await page.getByText('The signed files were ready on').waitFor({ timeout: 20_000 });
  expect([await page.locator('h1').textContent(), await page.locator('#content button').count(), await page.evaluate('document.activeElement.textContent')]).toEqual(['Document completed', 0, 'English']);
  expect([calls, (await signer(id)).language]).toEqual([[], 'pl']);
  if ((await b.client.getRequest(id)).status === 'completed') expect(JSON.parse(after)[1].language).toBe('pl');
  await page.context().close();
});

check('a drawing stays, and a page that is opened again is in the language that was chosen last', async () => {
  const { link } = await invite('pl'), page = await visit(link, { width: 360 });
  await read(page, 'ż-pl ');
  expect(await spoken(page)).toBe('pl');
  await page.locator('select').selectOption('drawn');
  const canvas = page.locator('#drawing'); await canvas.scrollIntoViewIfNeeded();
  const { x, y } = (await canvas.boundingBox())!;
  await page.mouse.move(x + 30, y + 30); await page.mouse.down(); for (let n = 1; n < 12; n++) await page.mouse.move(x + 30 + n * 18, y + 30 + (n % 2) * 40); await page.mouse.up();
  const drawn = () => page.evaluate('[...document.querySelector("#drawing").getContext("2d").getImageData(0, 0, 600, 180).data].filter(Boolean).length') as Promise<number>, before = await drawn();
  expect(before).toBeGreaterThan(500);
  await page.getByRole('button', { name: 'English', exact: true }).click();
  await page.getByRole('button', { name: 'Clear drawing', exact: true }).waitFor();
  expect([await drawn(), await page.locator('select').inputValue()]).toEqual([before, 'drawn']);
  await page.reload(); await read(page);
  expect([await spoken(page), await drawn()]).toEqual(['en-GB', before]);
  await page.context().close();
});

check('the language of the browser is only offered', async () => {
  const { id, link } = await invite(), page = await visit(link, { browser: 'pl-PL', width: 320 });
  await read(page);
  const offer = page.locator('#languages .offer');
  expect([await spoken(page), await offer.textContent(), await offer.getAttribute('lang'), 'language' in await signer(id), await sideways(page)]).toEqual(['en-GB', 'ż-pl Read this page in English Donaudampfschifffahrt', 'pl', false, 0]);
  await offer.click(); await page.getByText('ż-pl This page is now').waitFor();
  expect([await spoken(page), await offer.isVisible(), await page.evaluate('document.activeElement.textContent')]).toEqual(['pl', false, 'Polski']);
  await read(page, 'ż-pl ');
  await page.context().close();
  // Somebody with an English browser has the way back in the list, and it is there once.
  const back = await visit((await invite('pl')).link); await read(back, 'ż-pl ');
  expect([await back.locator('#languages .offer').isVisible(), await back.locator('#languages button:visible').allTextContents()]).toEqual([false, ['English', 'Polski', 'Română']]);
  await back.context().close();
});

check('a broken link is explained in the language of its address, then of the browser, then in English', async () => {
  const broken = b.f.config.baseUrl + '/sign/req_' + '0'.repeat(32);
  for (const [address, browser, language] of [['?language=pl', 'ro-RO', 'pl'], ['?language=xx', 'pl', 'pl'], ['', 'pl-PL', 'pl'], ['', 'de-DE', 'en-GB'], ['?language=en-GB', 'pl-PL', 'en-GB']] as const) {
    const page = await visit(broken + address + '#t=wrong', { browser });
    await page.getByText((language === 'pl' ? 'ż-pl ' : '') + 'This link does not work or has expired.').waitFor();
    expect([await spoken(page), await page.locator('#languages').isVisible()]).toEqual([language, false]);
    await page.context().close();
  }
}, /404|403|401/);

check('a draft says so, and a text without a translation is marked as English', async () => {
  const { link } = await invite('ro'), page = await visit(link, { width: 320 });
  await read(page, 'ż-ro ');
  expect(await page.locator('#languages .draft').textContent()).toMatch(/^ż-ro Draft translation/);
  const sign = page.getByRole('button', { name: 'Sign document', exact: true }), more = page.getByRole('button', { name: 'More', exact: true });
  expect([await sign.getAttribute('lang'), await more.getAttribute('lang'), await spoken(page)]).toEqual(['en-GB', 'en-GB', 'ro']);
  expect(await page.evaluate('[...document.querySelectorAll("main [lang=en-GB]")].map(node => node.textContent)')).toEqual(['English', 'More', 'Sign document']);
  await b.shot(page, 'languages-draft');
  await page.getByRole('button', { name: 'English', exact: true }).click(); await read(page);
  expect([await page.locator('#languages .draft').isVisible(), await sign.getAttribute('lang')]).toEqual([false, null]);
  await page.context().close();
});

check('nothing changes when the service does not answer or the link has ended', async () => {
  const { id, link } = await invite(), page = await visit(link);
  await read(page); await fillIn(page);
  for (const path of ['**/texts-pl.json', '**/link/sign/*/language']) {
    await page.route(path, route => route.abort());
    await choices(page).nth(1).click();
    await page.getByText('Connection lost. Check your connection and try again.').first().waitFor();
    expect([await spoken(page), await ticks(page), await nameField(page).inputValue(), (await signer(id)).language]).toEqual(['en-GB', [true, false, false], 'Ada Other', undefined]);
    await page.unroute(path);
  }
  await b.client.voidRequest(id, 'Mistake');
  await choices(page).nth(1).click();
  await page.locator('#languages').getByText('This link does not work or has expired.').waitFor();
  expect(await spoken(page)).toBe('en-GB');
  await page.context().close();
}, /Failed to load resource|ERR_FAILED|access control|404|403/);

check('the files can be read in every language too', async () => {
  const { id, link } = await invite('pl'), page = await visit(link);
  await read(page, 'ż-pl '); await fillIn(page, 'ż-pl ');
  for (const tick of await page.locator('input[type=checkbox]:visible').all()) await tick.check();
  await page.getByRole('button', { name: /^ż-pl Sign document/ }).click();
  const address = await until(() => b.f.mail.find(({ text }) => text.includes('/files/' + id))?.text.match(/http:\S+\/files\/\S+/)?.[0]);
  await page.context().close();
  const files = await visit(address.replace('?language=pl', ''), { width: 320 });
  await files.getByRole('button', { name: /^ż-pl Download/ }).first().waitFor();
  expect([await spoken(files), await sideways(files), await files.locator('h1').getAttribute('lang')]).toEqual(['pl', 0, '']);
  const calls: string[] = []; files.on('request', request => { calls.push(request.url()); });
  await files.getByRole('button', { name: 'English', exact: true }).click();
  await files.getByRole('button', { name: /^Download/ }).first().waitFor();
  expect([await spoken(files), calls, (await signer(id)).language]).toEqual(['en-GB', [], 'pl']);
  await files.context().close();
});

check('an amount with a comma is taken where people write it like that, and nowhere else', async () => {
  const { id, link } = await invite('pl', false, true), page = await visit(link);
  await read(page, 'ż-pl '); await fillIn(page, 'ż-pl ');
  const field = page.getByLabel(/Miete", in £|Miete, in £/), next = page.locator('#sign-requirements'), wrong = page.locator('.ask .issue').filter({ hasText: 'Write the amount' });
  // What the page sends, and what the service says to the same text when it comes from anywhere.
  const sent: string[] = [], answers = new URL(link).origin + `/link/sign/${id}/answers`, token = new URL(link).hash.slice(3);
  page.on('request', request => { if (request.url() === answers) sent.push(request.postDataJSON().answers.rent); });
  const ask = async (rent: string) => (await (await fetch(answers, { method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: JSON.stringify({ answers: { rent } }) })).json() as { issues: { path: string; message: string }[] }).issues.filter(({ path }) => path === 'answers.rent').map(({ message }) => message);
  for (const text of ['1250,500', '1.250,50', '1250.500', '1250,50']) expect([text, await ask(text)]).toEqual([text, [expect.stringContaining('for example 1250.50')]]);
  expect(await ask('1250.50')).toEqual([]);
  const type = async (text: string) => { await field.fill(text); await field.press('Tab'); await until(async () => !(await next.textContent())!.includes('Wait until') || undefined); };
  for (const text of ['1,250', '1.250', '1,250,50', '1250,500', '1250,505', '1.250,50', ',5']) { await type(text); expect([text, await wrong.isVisible(), await field.inputValue(), sent.at(-1)]).toEqual([text, true, text, text]); }
  for (const text of ['1250.5', ' 1250,50 ']) { await type(text); expect([text, await wrong.isVisible(), await field.inputValue()]).toEqual([text, false, text]); }
  // 1,250 could be taken for one and a quarter.
  const row = page.locator('.ask').filter({ has: field });
  await type('1250'); expect(await row.textContent()).toMatch(/Printed as: £1,250 \S+ż-pl The document writes amounts the English way\. In your language this is 1250,00 £\./);
  await type('950'); expect(await row.textContent()).toMatch(/Printed as: £950 [^.]*$/);
  await type(' 1250,50 ');
  // Before signing everybody sees how it will be printed.
  expect([await row.textContent(), await page.locator('.printed').textContent()]).toEqual([expect.stringMatching(/ż-pl Printed as: £1,250\.50 \S+ż-pl .* this is 1250,50 £\./), expect.stringContaining('£1,250.50')]);
  for (const tick of await page.locator('input[type=checkbox]:visible').all()) await tick.check();

  // In English it goes on as it will be printed, and a comma is refused there.
  await page.getByRole('button', { name: 'English', exact: true }).click(); await read(page);
  expect(await field.inputValue()).toBe(' 1250.50 ');
  await type('1250,50'); expect(await wrong.isVisible()).toBe(true);
  await type('1250.50'); expect(await row.textContent()).toMatch(/Printed as: £1,250\.50$/);
  for (const tick of await page.locator('input[type=checkbox]:visible').all()) await tick.check();
  await page.getByRole('button', { name: 'Sign document' }).click();
  await until(async () => (await signer(id)).answers?.rent === '1250.50' || undefined);
  await page.context().close();
});

check('a table can name the language of each signer', async () => {
  const document = await b.client.uploadPdf(b.f.bytes, 'Letter.pdf');
  await b.client.createTemplate({ name: 'Letter', documentId: document.id, title: 'Letter', roles: [{ key: 'tenant', label: 'Tenant', order: 1 }], placement: { mode: 'fields', fields: [{ signer: 'tenant', type: 'signature', ...box(50, 600, 180, 50) }] } } as never);
  const page = await b.software({ width: 320 }), office = await b.screens(page), press = (name: string) => office.getByRole('button', { name, exact: true }).click();
  const begin = async (rows: string) => {
    await press('Send to many'); await office.getByLabel('Template').selectOption({ label: 'Letter' }); await press('Use this template');
    await office.getByLabel('Or paste the rows here').fill(rows); await press('Use the pasted rows');
  };
  await begin('Name\tEmail\tLanguage\nAda\tada@example.com\tpolish\nBen\tben@example.com\t\nCem\tcem@example.com\tKlingon');
  const field = office.getByRole('group', { name: 'Tenant: language (can stay empty)', exact: true });
  await field.getByText('Row 2: Polski').waitFor();
  expect(await office.evaluate('document.documentElement.scrollWidth <= document.documentElement.clientWidth')).toBe(true);
  await field.getByLabel('Comes from').selectOption({ label: 'Leave it empty' }); await field.getByText('usual language of your account').waitFor();
  await field.getByLabel('Comes from').selectOption({ label: 'The same for everybody' }); await field.getByRole('textbox', { name: 'For everybody' }).fill('romana'); await field.getByText('Română').waitFor();
  await field.getByLabel('Comes from').selectOption({ label: 'Column: Language' });
  await press('Check all rows');
  await office.getByText('Row 4, Tenant: language: Write one of English, Polish, Romanian (“Klingon”)').waitFor();
  await press('Leave this row out and check again');
  await office.getByText('This is document 1, from row 2 of your table.').waitFor();
  await office.getByRole('checkbox').check(); await press('Send 2 documents');
  await office.getByText('All documents were sent.').waitFor({ timeout: 30_000 });
  expect((await b.client.listRequests()).data.filter(({ title }) => title === 'Letter').map(({ signers }) => [signers[0]!.name, signers[0]!.language]).sort()).toEqual([['Ada', 'pl'], ['Ben', undefined]]);
  const first = await visit(await until(() => b.f.mailbox('ada@example.com'))); await read(first, 'ż-pl ');
  await first.context().close(); await page.close();
});

check('a name that cannot be printed leads to drawing it, in every language', async () => {
  const { id, link } = await invite('pl'), page = await visit(link);
  await read(page, 'ż-pl '); await fillIn(page, 'ż-pl ');
  const typed = page.locator('input[autocomplete=name]');
  await typed.fill('王'); await typed.press('Tab');
  for (const tick of await page.locator('input[type=checkbox]:visible').all()) await tick.check();
  await page.getByRole('button', { name: /^ż-pl Sign document/ }).click();
  await page.getByText(/^ż-pl Your typed name cannot be printed using the available letters/).waitFor();
  expect([await page.locator('#drawing').isVisible(), (await signer(id)).status]).toEqual([true, 'viewed']);
  await page.context().close();
}, /422|400/);

check('after the last signature the page waits quietly until the files are ready, and the download page explains them in plain words', async () => {
  const { link } = await invite('pl'), page = await visit(link, { width: 320 });
  await read(page, 'ż-pl '); await fillIn(page, 'ż-pl ');
  for (const tick of await page.locator('input[type=checkbox]:visible').all()) await tick.check();
  // As on a busy server: the files are not ready at first.
  let ready = false, asked = 0;
  await page.route('**/outcome', async route => {
    asked++;
    const answer = await route.fetch(), now = await answer.json() as { requestStatus: string };
    await route.fulfill({ response: answer, json: now.requestStatus === 'completed' && !ready ? { ...now, requestStatus: 'completing', endedAt: null } : now });
  });
  await page.getByRole('button', { name: /^ż-pl Sign document/ }).click();
  const again = page.getByRole('button', { name: /^ż-pl Check again/ });
  await again.waitFor();
  expect([await page.evaluate('document.activeElement.id'), /ż-pl .*You will get an email with a link to them/.test((await page.locator('#status').textContent())!)]).toEqual(['heading', true]);
  expect(await page.locator('#content button').allTextContents()).toEqual([expect.stringContaining('Check again'), expect.stringContaining('Save a copy')]);
  await page.keyboard.press('Tab'); await page.keyboard.press('Enter');
  await page.getByText(/^ż-pl Not ready yet/).waitFor();
  // Looking again moves nothing, also not the place of the keyboard.
  const before = asked;
  await until(() => asked > before || undefined);
  expect([await sideways(page), await page.evaluate('document.activeElement.textContent')]).toEqual([0, expect.stringContaining('Check again')]);
  await b.shot(page, 'waiting-320');
  // Somebody who is choosing a language stays there when the page changes.
  await page.getByRole('button', { name: 'Română', exact: true }).focus();
  ready = true;
  await page.getByText(/^ż-pl You signed on .*The signed files were ready on/).waitFor({ timeout: 20_000 });
  expect([await page.locator('#content button').count(), await page.evaluate('document.activeElement.textContent')]).toEqual([0, 'Română']);
  await page.context().close();

  const files = await visit(await until(() => b.f.mail.find(mail => mail.to.email === `person-${count}@example.com` && mail.text.includes('/files/'))?.text.match(/http:\S+\/files\/\S+/)?.[0]), { width: 320 });
  await files.getByText(/^ż-pl A small file for computers/).waitFor();
  expect([await files.getByText('Ed25519').isVisible(), await sideways(files)]).toEqual([false, 0]);
  expect(await files.getByRole('button', { name: /^ż-pl Download / }).count()).toBe(3);
  await b.shot(files, 'files-320');
  const exactly = files.locator('summary');
  await exactly.focus(); await files.keyboard.press('Enter');
  expect([await files.getByText('Ed25519').isVisible(), await sideways(files)]).toEqual([true, 0]);
  const saved = files.waitForEvent('download');
  await files.getByRole('button', { name: /^ż-pl Download ż-pl Signed document/ }).click(); await saved;
  await files.getByText(/^ż-pl The file is complete/).waitFor();
  await files.context().close();
});
