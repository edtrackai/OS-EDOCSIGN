import { PDFDocument, StandardFonts } from 'pdf-lib';
import { afterAll, beforeAll, expect, test } from 'vitest';
import type { Page } from 'playwright-core';
import { until } from '../../__tests__/integration-fixture.js';
import { SENDER_CONFIRMATION } from '../../contract/index.js';
import { databaseUrl } from '../../store/__tests__/database.js';
import { officeBrowser } from './browser-fixture.js';

// The page for signing: somebody gets through it with the bar at the bottom alone, and the bar never stands in the way.
let b: Awaited<ReturnType<typeof officeBrowser>>;
beforeAll(async () => {
  if (!databaseUrl) return;
  b = await officeBrowser();
  // The customer's account is made when the screens are first opened.
  const page = await b.software(); await b.screens(page); await page.close();
}, 60_000);
afterAll(async () => { await b?.close(); }, 30_000);
const check = (name: string, run: () => Promise<void>, expected?: RegExp) => test.skipIf(!databaseUrl)(name, async () => {
  b.state.problems.length = 0;
  try { await run(); expect(b.state.problems.filter(problem => !expected?.test(problem))).toEqual([]); } catch (error) { await b.failed('signing-' + name.replace(/\W+/g, '-').slice(0, 40)); throw error; }
}, 60_000);

const at = (page: number, x: number, y: number, width: number, height: number) => ({ page, x, y, width, height });
async function open(name: string, size: { width: number; height: number }, { pages = 2, tap = false, question = 'Deposit', date = false } = {}) {
  const pdf = await PDFDocument.create(), font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let n = 1; n <= pages; n++) for (let line = 0; line < 20; line++) { if (!line) pdf.addPage([595, 842]); pdf.getPage(n - 1).drawText('This is line ' + (line + 1) + ' of an agreement with an ordinary size of letters.', { x: 50, y: 780 - line * 18, size: 10.5, font }); }
  const document = await b.client.uploadPdf(Buffer.from(await pdf.save()), 'agreement.pdf'), email = name + '@example.com';
  const { id } = await b.client.createRequest({ documentId: document.id, title: 'Agreement', senderName: 'Example Ltd', senderConfirmation: { version: SENDER_CONFIRMATION.version, accepted: true, confirmedBy: 'S' },
    signers: [{ key: 'a', name: 'Ada Signer', email, order: 1 }], placement: { mode: 'fields',
      fields: [{ signer: 'a', type: 'signature', ...at(pages, 50, 600, 180, 50) }, ...Array.from({ length: pages }, (_, n) => ({ signer: 'a', type: 'initials', ...at(n + 1, 500, 800, 50, 18) }))],
      inputs: [{ signer: 'a', key: 'pets', label: 'Which pets do you have?', kind: 'text', required: false, size: 10.5, boxes: [at(1, 50, 500, 300, 18)] },
        { signer: 'a', key: 'deposit', label: question, kind: 'money', symbol: '£', required: true, size: 10.5, boxes: [at(pages, 50, 530, 120, 18)] },
        ...(date ? [{ signer: 'a', key: 'moving', label: 'Moving in', kind: 'date', required: false, size: 10.5, boxes: [at(1, 380, 500, 160, 18)] }] : []),
        { signer: 'a', key: 'rules', label: 'I have read the house rules', kind: 'checkbox', required: true, size: 10.5, boxes: [at(pages, 50, 560, 14, 14)] }] } } as never);
  const page = await b.browser.newPage({ viewport: size, ...(tap && process.env.OFFICE_BROWSER !== 'firefox' ? { hasTouch: true } : {}) });
  page.setDefaultTimeout(8_000);
  page.on('pageerror', error => b.state.problems.push('error: ' + error.message));
  await page.goto(await until(() => b.f.mailbox(email)));
  await ready(page);
  return { page, id };
}
const ready = (page: Page) => page.locator('.reading p[role=status]').first().filter({ hasText: /^Page \d+ of \d+\. / }).waitFor();
const next = (page: Page) => page.getByRole('button', { name: 'Next', exact: true });
/** A press right after Next is ignored, so somebody who means it comes a moment later. */
const moment = async (page: Page) => { await page.evaluate('new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))'); await page.waitForTimeout(700); };
const step = (page: Page) => page.locator('#next-step').textContent();
const focused = (page: Page) => page.evaluate('document.activeElement.getAttribute("aria-label") || document.activeElement.parentElement.textContent') as Promise<string>;
const covered = `(() => { const bar = document.querySelector('.next-bar'), at = document.activeElement.getBoundingClientRect(); return !bar.contains(document.activeElement) && getComputedStyle(bar).visibility !== 'hidden' && document.activeElement.className !== 'page-frame' && at.bottom > bar.getBoundingClientRect().top + 1 && at.top < bar.getBoundingClientRect().bottom; })()`;
const readAll = async (page: Page) => {
  for (let n = 0; n < 8 && (await step(page))!.startsWith('Read'); n++) { const before = await step(page); await next(page).click(); await until(async () => await step(page) !== before || undefined); }
  await ready(page);
};
const sideways = (page: Page) => page.evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth');

for (const width of [360, 1280]) check(`somebody signs by pressing Next, ${width} wide`, async () => {
  const { page, id } = await open('steps-' + width, { width, height: 700 }), steps: string[] = [];
  const go = async () => {
    const now = (await step(page))!;
    // The bar shows the first of the things that the button waits for, and never anything else.
    expect((await page.locator('#sign-requirements').textContent())!.startsWith(now)).toBe(true);
    steps.push(now.replace(/\d+ (more )?pages?/, 'more'));
    await next(page).click();
  };
  for (let n = 0; n < 6 && (await step(page))!.startsWith('Read'); n++) { const before = await step(page); await go(); await until(async () => await step(page) !== before || undefined); }
  await ready(page);
  await b.shot(page, 'page-steps-' + width);
  await go();
  expect(await focused(page)).toMatch(/^Deposit/);
  await page.keyboard.type('1250.5'); await page.keyboard.press('Tab');
  await until(async () => (await step(page))!.startsWith('Tick “') || undefined);
  await go(); await moment(page);
  await page.keyboard.press('Space');
  await until(async () => (await step(page)) === 'Add your signature' || undefined);
  await go();
  expect(await focused(page)).toBe('Your name');
  await page.keyboard.type('Ada Signer');
  await go();
  expect(await focused(page)).toMatch(/^I confirm that I am Ada Signer/);
  // Nothing is ticked for anybody, and the bar itself never signs.
  expect(await page.getByRole('checkbox', { name: /^I confirm that I am/ }).isChecked()).toBe(false);
  // What is recorded can be read at the same time as the sentence to agree to.
  const facts = (await page.getByText(/The service does not check your identity/).boundingBox())!;
  expect(facts.y).toBeGreaterThanOrEqual(0); expect(facts.y + facts.height).toBeLessThan(700);
  await moment(page);
  await page.keyboard.press('Space');
  await until(async () => (await step(page)) === 'Ready to sign' || undefined);
  await page.evaluate('scrollTo(0, 0)');
  await next(page).click();
  expect(await page.evaluate('document.activeElement.textContent')).toBe('Sign document');
  expect((await b.client.getRequest(id)).signers[0]!.status).toBe('viewed');
  expect(steps.filter((each, index) => each !== steps[index - 1])).toEqual(['Read more', 'Fill in “Deposit” and 1 more', 'Tick “I have read the house rules”', 'Add your signature', 'Tick the box to agree']);
  expect(await sideways(page)).toBeLessThanOrEqual(0);
  // While the signature is on its way there is no next step.
  let send = () => {};
  const held = new Promise<void>(resolve => { send = resolve; });
  await page.route('**/link/sign/' + id, async route => { if (route.request().method() === 'POST') await held; await route.continue(); });
  await moment(page);
  await page.keyboard.press('Enter');
  await until(async () => await step(page) === 'Sending…' || undefined);
  expect(await page.locator('.next-bar').isVisible()).toBe(false);
  send();
  await page.getByRole('heading', { name: 'Signature recorded' }).waitFor();
  expect(await page.locator('.next-bar').count()).toBe(0);
});

/** Everything is done except the last press. */
async function almost(name: string) {
  const opened = await open(name, { width: 390, height: 700 }), { page } = opened;
  await readAll(page);
  await page.getByRole('textbox', { name: /^Deposit/ }).fill('10'); await page.keyboard.press('Tab');
  await page.getByRole('checkbox', { name: 'I have read the house rules' }).check();
  await page.getByRole('textbox', { name: 'Your name', exact: true }).fill('Ada Signer');
  await page.getByRole('checkbox', { name: /^I confirm that I am/ }).check();
  await until(async () => await step(page) === 'Ready to sign' || undefined);
  const sends: string[] = [];
  page.on('request', request => { if (request.method() === 'POST' && request.url().endsWith('/link/sign/' + opened.id)) sends.push(request.url()); });
  return { ...opened, sends };
}

check('nobody can sign while the page of the document is not there', async () => {
  const { page, sends } = await almost('held');
  // Everything that the page asks the reader of the PDF is held back.
  await page.evaluate(`(() => { const send = Worker.prototype.postMessage, waiting = []; Worker.prototype.postMessage = function (...words) { waiting.push([this, words]); };
    window.goOn = () => { Worker.prototype.postMessage = send; for (const [worker, words] of waiting) send.apply(worker, words); }; })()`);
  await page.getByRole('button', { name: 'Previous page', exact: true }).click();
  await until(async () => await step(page) === 'Wait for the page to display' || undefined);
  const sign = page.getByRole('button', { name: 'Sign document', exact: true });
  expect([await sign.isDisabled(), await page.locator('#sign-requirements').textContent()]).toEqual([true, 'Wait for the page to display.']);
  await sign.evaluate((button: { click(): void }) => button.click());
  await moment(page);
  expect(sends).toEqual([]);
  await page.evaluate('goOn()');
  await until(async () => await step(page) === 'Ready to sign' || undefined);
  await sign.click();
  await page.getByRole('heading', { name: 'Signature recorded' }).waitFor();
  expect(sends).toHaveLength(1);
});

check('a page that hangs after Next signs only once somebody could see the last step', async () => {
  const { page, sends } = await almost('hangs');
  // Next, then nothing is drawn for a second, and only then the second press.
  const press = `document.activeElement.click()`;
  await page.evaluate(`document.querySelector('.next-bar button').click(); for (const end = performance.now() + 1000; performance.now() < end;); ${press}`);
  expect(await page.evaluate('document.activeElement.textContent')).toBe('Sign document');
  // Whoever goes on pressing while it hangs again has not seen it either.
  await page.evaluate(`${press}; for (const end = performance.now() + 1000; performance.now() < end;); ${press}`);
  await page.waitForTimeout(300);
  expect([sends, await step(page)]).toEqual([[], 'Ready to sign']);
  await moment(page);
  await page.keyboard.press('Enter');
  await page.getByRole('heading', { name: 'Signature recorded' }).waitFor();
  expect(sends).toHaveLength(1);
});

check('a box on the page opens its field, and its field shows the box', async () => {
  const { page } = await open('tap', { width: 390, height: 800 }, { pages: 1, tap: true });
  const press = async (x: number, y: number) => {
    await page.locator('.page').scrollIntoViewIfNeeded();
    const area = (await page.locator('.page').boundingBox())!, scale = area.width / 595;
    // In the middle of the screen, where the bar is not.
    await page.evaluate(`scrollBy(0, ${area.y + y * scale - 300})`);
    const now = (await page.locator('.page').boundingBox())!;
    await page.mouse.click(now.x + x * scale, now.y + y * scale);
  };
  await press(60, 509);
  expect(await focused(page)).toMatch(/^Which pets/);
  // A finger needs more room than a box of 14 points has.
  await press(70, 567);
  expect(await focused(page)).toBe('I have read the house rules');
  expect(await page.getByRole('checkbox', { name: 'I have read the house rules' }).isChecked()).toBe(false);
  await press(140, 625);
  expect(await focused(page)).toBe('Your name');
  await page.getByRole('button', { name: 'Make text readable' }).click();
  await page.getByRole('button', { name: 'Show on the page: Deposit' }).click();
  await until(async () => await page.evaluate(`(() => { const box = document.querySelector('.box.selected').getBoundingClientRect(), frame = document.querySelector('.page-frame').getBoundingClientRect(); return box.left >= frame.left - 1 && box.right <= frame.right + 1 && box.top >= frame.top && box.bottom <= frame.bottom && box.top >= 0 && box.bottom <= innerHeight; })()`) || undefined);
  await page.getByRole('button', { name: 'Show the whole page' }).click();
  await until(async () => await page.evaluate('document.querySelector(".page-frame").scrollWidth <= document.querySelector(".page-frame").clientWidth') || undefined);
});

check('the bar covers nothing that somebody uses', async () => {
  const { page } = await open('covers', { width: 390, height: 700 });
  await page.evaluate('document.querySelector("#heading").focus()');
  const names: string[] = [];
  for (let n = 0; n < 40; n++) {
    await page.keyboard.press('Tab');
    // After the last one the browser itself has the focus.
    if (await page.evaluate('document.activeElement === document.body')) break;
    const name = await focused(page);
    names.push(name);
    // WebKit scrolls to the field only when it draws the page the next time.
    await page.evaluate('new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))');
    expect(await page.evaluate(covered), name).toBe(false);
  }
  expect(names.length).toBeGreaterThan(12);
  // Drawing needs the whole area.
  await page.getByLabel('Signature method').selectOption('drawn');
  await page.locator('#drawing').scrollIntoViewIfNeeded();
  await until(async () => !(await page.locator('.next-bar').isVisible()) || undefined);
  // Much enlarged, or on a low screen, there is no room for a bar that stays.
  await page.setViewportSize({ width: 320, height: 200 });
  expect(await page.evaluate('getComputedStyle(document.querySelector(".next-bar")).position')).toBe('static');
  expect(await sideways(page)).toBeLessThanOrEqual(0);
});

check('a second press after Next neither ticks nor signs', async () => {
  const { page, id } = await open('twice', { width: 390, height: 700 }, { pages: 1 });
  const agree = page.getByRole('checkbox', { name: /^I confirm that I am/ }), rules = page.getByRole('checkbox', { name: 'I have read the house rules' });
  await readAll(page);
  // The bar is away while the button for signing is on the screen.
  const toNext = async () => { await page.evaluate('scrollTo(0, 0)'); await next(page).focus(); };
  const twice = async (key: string) => { await toNext(); await page.keyboard.press(key); await page.keyboard.press(key); };
  await page.getByRole('textbox', { name: /^Deposit/ }).fill('10'); await page.keyboard.press('Tab');
  await until(async () => (await step(page))!.startsWith('Tick “') || undefined);
  await twice('Space');
  expect(await focused(page)).toBe('I have read the house rules'); expect(await rules.isChecked()).toBe(false);
  await moment(page); await rules.check(); await page.getByRole('textbox', { name: 'Your name', exact: true }).fill('Ada Signer');
  await until(async () => (await step(page))!.startsWith('Tick the box') || undefined);
  await twice('Space');
  expect(await focused(page)).toMatch(/^I confirm that I am/); expect(await agree.isChecked()).toBe(false);
  // The press begins early and ends late.
  await toNext(); await page.keyboard.press('Space'); await page.waitForTimeout(300);
  await page.keyboard.down('Space'); await moment(page); await page.keyboard.up('Space');
  expect(await agree.isChecked()).toBe(false);
  await moment(page); await page.keyboard.press('Space');
  expect(await agree.isChecked()).toBe(true);
  let sent = 0;
  page.on('request', request => { if (request.method() === 'POST' && request.url().endsWith('/link/sign/' + id)) sent++; });
  expect(await step(page)).toBe('Ready to sign');
  await twice('Enter');
  expect(await page.evaluate('document.activeElement.textContent')).toBe('Sign document');
  for (let n = 0; n < 5; n++) { await page.waitForTimeout(200); await page.keyboard.press('Enter'); }
  // A key that is held down goes on for as long as somebody likes.
  await toNext(); await page.keyboard.down('Enter'); await moment(page);
  for (let n = 0; n < 5; n++) await page.keyboard.down('Enter');
  await page.keyboard.up('Enter');
  await page.waitForTimeout(300);
  expect(sent).toBe(0); expect((await b.client.getRequest(id)).signers[0]!.status).toBe('viewed');
  await page.keyboard.press('Enter');
  await page.getByRole('heading', { name: 'Signature recorded' }).waitFor();
  expect(sent).toBe(1);
});

for (const question of ['W'.repeat(200), 'What did you agree about the deposit with us, '.repeat(5).slice(0, 199) + '?']) check('a long question leaves room for the page ' + question.slice(0, 4), async () => {
  const { page } = await open('long-' + question.charCodeAt(1), { width: 320, height: 568 }, { pages: 1, question });
  await readAll(page);
  await until(async () => (await step(page))!.startsWith('Fill in “' + question.slice(0, 40)) || undefined);
  expect((await step(page))!.length).toBeLessThan(80);
  await b.shot(page, 'page-long-' + question.charCodeAt(1));
  expect((await page.locator('.next-bar').boundingBox())!.height).toBeLessThan(96);
  await page.evaluate('document.querySelector("#heading").focus()');
  for (let n = 0; n < 40; n++) {
    await page.keyboard.press('Tab');
    if (await page.evaluate('document.activeElement === document.body')) break;
    await page.evaluate('new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))');
    expect(await page.evaluate(covered), await focused(page)).toBe(false);
  }
  expect(await sideways(page)).toBeLessThanOrEqual(0);
});

check('the same answer typed again is checked again', async () => {
  const { page } = await open('again', { width: 390, height: 700 }, { pages: 1 });
  await readAll(page);
  const field = page.getByRole('textbox', { name: /^Deposit/ });
  await field.fill('10'); await page.keyboard.press('Tab');
  const onPage = () => page.locator('.page').evaluate(node => [...node.querySelectorAll('svg text')].map(each => each.textContent).join(' '));
  await until(async () => (await onPage()).includes('10') || undefined);
  await field.fill('1'); await field.fill('10');
  expect(await page.locator('#sign-requirements').textContent()).toContain('Wait until what you filled in is checked');
  await page.keyboard.press('Tab');
  await until(async () => (await onPage()).includes('10') || undefined);
  // Voice control presses Next without leaving the field.
  await page.getByRole('checkbox', { name: 'I have read the house rules' }).check();
  await field.fill('25');
  await until(async () => await step(page) === 'Wait until what you filled in is checked' || undefined);
  await page.evaluate('document.querySelector(".next-bar button").click()');
  await until(async () => (await onPage()).includes('25') || undefined);
});

// The other browsers have another field for dates, or none.
if (!process.env.OFFICE_BROWSER || process.env.OFFICE_BROWSER === 'chromium') check('a date that is only half there is named at once', async () => {
  const { page } = await open('half', { width: 390, height: 700 }, { pages: 1, date: true });
  // Nothing else changes the page any more.
  await page.getByText('The document shows what will be printed.').waitFor();
  await page.getByLabel(/^Moving in/).focus(); await page.keyboard.type('12');
  await until(async () => (await page.locator('#sign-requirements').textContent())!.includes('Complete the date for “Moving in”, or empty it') || undefined);
  // The month is finished, so the cursor stands in the day.
  await page.keyboard.press('ArrowLeft'); await page.keyboard.press('Backspace');
  await until(async () => !(await page.locator('#sign-requirements').textContent())!.includes('Complete the date') || undefined);
});

check('Next opens exactly what the bar names, and a new page at its beginning', async () => {
  const { page } = await open('exact', { width: 390, height: 700 });
  const top = () => page.evaluate('document.querySelector(".page-frame").scrollTop') as Promise<number>;
  expect(await step(page)).toBe('Read 2 pages');
  await next(page).click();
  await until(async () => await step(page) === 'Read 1 more page' || undefined);
  await page.evaluate('document.querySelector(".page-frame").scrollTo(0, 9999)');
  expect(await top()).toBeGreaterThan(100);
  await next(page).click();
  await page.getByRole('img', { name: 'Document page 2' }).waitFor();
  expect(await top()).toBe(0);
  await until(async () => (await step(page))!.startsWith('Fill in') || undefined);
  // Somebody asks for a box on another page and types on at once. When that page is there, the field is still on the screen and has every letter.
  await page.evaluate('[...document.querySelectorAll("button")].find(each => each.getAttribute("aria-label") === "Show on the page: Which pets do you have?").click(); document.querySelector("input[autocomplete=name]").focus()');
  await page.keyboard.type('Ada');
  await page.getByRole('img', { name: 'Document page 1' }).waitFor(); await ready(page);
  await page.evaluate('new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))');
  const name = page.getByRole('textbox', { name: 'Your name', exact: true }), seen = (await name.boundingBox())!;
  expect(await name.inputValue()).toBe('Ada');
  expect(seen.y).toBeGreaterThanOrEqual(0); expect(seen.y + seen.height).toBeLessThanOrEqual(700);
  await name.fill('');
  // One field is wrong and another one is empty.
  await page.getByRole('textbox', { name: 'Which pets' }).fill('W'.repeat(100)); await page.keyboard.press('Tab');
  await page.getByText('does not fit in its place').waitFor();
  expect(await step(page)).toBe('Fill in “Deposit” and 1 more');
  await next(page).click();
  expect(await focused(page)).toMatch(/^Deposit/);
  await page.keyboard.type('10'); await page.getByRole('checkbox', { name: 'I have read the house rules' }).check();
  await until(async () => await step(page) === 'Correct what you filled in' || undefined);
  await next(page).click();
  expect(await focused(page)).toMatch(/^Which pets/);
  // Without a connection the way on is to check again.
  await page.route('**/answers', route => route.abort());
  await page.getByRole('textbox', { name: 'Which pets' }).fill('Two cats'); await page.keyboard.press('Tab');
  await page.getByRole('button', { name: 'Check again' }).waitFor();
  expect(await step(page)).toBe('Wait until what you filled in is checked');
  await next(page).click();
  expect(await page.evaluate('document.activeElement.textContent')).toBe('Check again');
  await page.unroute('**/answers'); await page.keyboard.press('Enter');
  await until(async () => await step(page) === 'Add your signature' || undefined);
}, /ERR_FAILED|aborted/i);
