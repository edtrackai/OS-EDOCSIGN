import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { chromium, firefox, webkit, type Frame, type Page } from 'playwright-core';
import { expect, test } from 'vitest';
import { databaseUrl } from '../../store/__tests__/database.js';
import { freePort, integration, until } from '../../__tests__/integration-fixture.js';
import { exampleSoftware, type SignedInUser } from '../../../examples/connect/server.mjs';
import { createClient, sha256, signFromLink } from '../../../examples/outside-client/client.mjs';

const shots = process.env.OFFICE_SCREENSHOTS;
async function shot(page: Page, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: `${shots}/${name}.png`, fullPage: true });
}

// Uses the example in examples/connect as it is, on another address than the service, in a real browser.
test.skipIf(!databaseUrl)('a person sends a document from inside other software and gets the signed file back', async () => {
  const [port, strangerPort] = [await freePort(), await freePort()];
  const f = await integration({ OFFICE_FRAME_ORIGINS: `http://localhost:${port}` });
  const service = await f.start();
  const account = await service.keys.createAccount('Example Ltd');
  const { plaintext: apiKey } = await service.keys.createKey({ accountId: account.id, label: 'Office', expiresAt: null,
    scopes: ['sessions:create', 'sessions:create_manager', 'requests:read'] });
  const client = createClient({ baseUrl: f.config.baseUrl, apiKey });
  let user: SignedInUser | null = { person: { id: 'ann', name: 'Ann Sender', email: 'ann@example.com' } };
  const options = { signingUrl: f.config.baseUrl, apiKey, signedInUser: () => user };
  const servers = [exampleSoftware(options).listen(port, '127.0.0.1'), exampleSoftware(options).listen(strangerPort, '127.0.0.1')];
  // OFFICE_BROWSER=firefox or webkit needs Playwright's own copy of that browser.
  const other = { firefox, webkit }[process.env.OFFICE_BROWSER ?? ''];
  const browser = await (other ? other.launch() : chromium.launch({ ...(process.env.CHROME_EXECUTABLE ? { executablePath: process.env.CHROME_EXECUTABLE } : { channel: 'chrome' }), headless: true }));
  const problems: string[] = [];
  let opened = 0;
  const pdf = { name: 'Supply_agreement 2027.pdf', mimeType: 'application/pdf', buffer: Buffer.from(f.bytes) };
  async function software(at: number, width = 1280) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    page.setDefaultTimeout(8_000);
    page.on('request', request => { if (request.url().endsWith('/office/session')) opened++; });
    page.on('pageerror', error => problems.push('error: ' + error.message));
    page.on('console', message => { if (message.type() === 'error') problems.push(message.text()); });
    await page.goto(`http://localhost:${at}/`);
    await page.getByRole('button', { name: 'Documents to sign' }).click();
    return page;
  }
  async function screens(page: Page): Promise<Frame> {
    return until(() => page.frames().find(frame => frame.url().startsWith(f.config.baseUrl + '/office')));
  }
  async function fill(frame: Frame, person: [string, string], number = 1) {
    const box = frame.getByRole('group', { name: 'Person ' + number, exact: true });
    await box.getByLabel('Full name').fill(person[0]);
    await box.getByLabel('Email address').fill(person[1]);
  }
  try {
    const page = await software(port);
    const office = await screens(page);
    await office.getByText('Example Ltd · Ann Sender').waitFor();
    await office.getByText('No documents yet.').waitFor();
    // The code is gone from the address and nothing private is stored.
    expect(await office.evaluate('[location.hash, JSON.stringify(sessionStorage), JSON.stringify(localStorage), document.cookie]')).toEqual(['', '{}', '{}', '']);

    // Mistakes are named, and nothing typed is lost.
    await office.getByRole('button', { name: 'New document' }).first().click();
    await office.getByRole('button', { name: 'Next: where they sign' }).click();
    await office.getByText('Choose a PDF file first.').waitFor();
    await office.getByLabel('PDF file, up to 20 MB').setInputFiles({ ...pdf, buffer: Buffer.from('not a pdf') });
    await fill(office, ['Ada Signer', 'ada@example']);
    await office.getByRole('button', { name: 'Next: where they sign' }).click();
    const invalid = office.getByRole('alert').filter({ hasText: /\S/ });
    await invalid.filter({ hasText: /not a readable PDF/ }).waitFor();
    expect(await office.getByLabel('Full name').inputValue()).toBe('Ada Signer');
    await office.getByLabel('PDF file, up to 20 MB').setInputFiles(pdf);
    expect(await office.getByLabel('Title').inputValue()).toBe('Supply agreement 2027');
    await office.getByRole('button', { name: 'Next: where they sign' }).click();
    await office.getByText(/Person 1, email: /).waitFor();
    await fill(office, ['Ada Signer', 'ada@example.com']);
    await office.getByRole('button', { name: 'Add another person' }).click();
    await fill(office, ['Ben Signer', 'ben@example.com'], 2);
    await office.getByLabel('When do they get the document?').selectOption('ordered');
    await office.getByLabel('Message (you can leave this empty)').fill('Please sign by Friday.');
    await shot(page, '1-new-document');
    await office.getByRole('button', { name: 'Next: where they sign' }).click();

    await office.getByRole('button', { name: 'Put boxes on the document' }).click();
    const add = office.getByRole('button', { name: 'Add box to this page' });
    await until(async () => await add.isEnabled() || undefined);
    await add.click();
    await office.getByRole('combobox', { name: /^Signer/ }).selectOption({ label: 'Ben Signer' });
    await add.click();
    await shot(page, '2-boxes');
    await office.getByRole('button', { name: 'Save boxes' }).click();

    await office.getByRole('heading', { name: 'Check and send' }).waitFor();
    await office.getByText('Box 2: Ben Signer – signature, page 1').waitFor();
    const send = office.getByRole('button', { name: 'Send to 2 people' });
    await until(async () => await office.locator('.page .box').count() === 2 || undefined);
    await send.click({ force: true });
    await office.getByText('Tick the statement first.').waitFor();
    expect(f.mail).toEqual([]);
    await office.getByRole('checkbox').check();
    await shot(page, '3-check');
    await send.click();
    await office.getByText('Sent. Each person gets an email').waitFor();
    await shot(page, '4-sent');

    await signFromLink(await until(() => f.mailbox('ada@example.com')));
    await office.getByRole('button', { name: 'Refresh' }).click();
    await office.getByText(/Ada Signer \(ada@example.com\): signed/).waitFor();
    await signFromLink(await until(() => f.mailbox('ben@example.com')));
    const [request] = (await client.listRequests()).data;
    await until(async () => (await client.getRequest(request!.id)).status === 'completed' || undefined);
    await office.getByRole('button', { name: 'Refresh' }).click();
    const [download] = await Promise.all([page.waitForEvent('download'), office.getByRole('button', { name: 'Download: Signed document' }).click()]);
    expect(download.suggestedFilename()).toBe('Supply agreement 2027 (signed).pdf');
    expect(sha256(readFileSync(await download.path()))).toBe((await client.getRequest(request!.id)).hashes.sealed);
    await office.getByText('What happened so far').click();
    await office.getByText(/: Sent \(Ann Sender\)/).waitFor();
    await shot(page, '5-finished');

    // Somebody else in the company sees nothing of it, a manager does.
    user = { person: { id: 'bob', name: 'Bob Sender', email: 'bob@example.com' } };
    const bob = await screens(await software(port));
    await bob.getByText('No documents yet.').waitFor();
    user = { person: { id: 'eve', name: 'Eve Manager', email: 'eve@example.com' }, role: 'manager' };
    const phone = await software(port, 390), manager = await screens(phone);
    await manager.getByRole('button', { name: 'Supply agreement 2027' }).waitFor();
    await manager.getByText('2 of 2 signed').waitFor();
    await shot(phone, '6-phone-list');
    await manager.getByRole('button', { name: 'New document' }).first().click();
    await shot(phone, '7-phone-new');
    // Nothing is wider than a phone.
    expect(await manager.evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth')).toBeLessThanOrEqual(0);

    // The sessions are ended. The page says so, and the software offers to open it again.
    // Only the two refusals above may show in the console. Firefox does not report those.
    const refusals = ['Failed to load resource: the server responded with a status of 422 (Unprocessable Entity)', 'Failed to load resource: the server responded with a status of 400 (Bad Request)'];
    expect(problems).toEqual(process.env.OFFICE_BROWSER === 'firefox' ? [] : refusals);
    problems.length = 0;
    await fetch(f.config.baseUrl + '/v1/office-sessions/end', { method: 'POST', headers: { authorization: 'Bearer ' + apiKey, 'content-type': 'application/json' }, body: '{"personId":"bob"}' });
    const bobPage = bob.page();
    await bob.getByRole('button', { name: 'Refresh' }).click();
    user = { person: { id: 'bob', name: 'Bob Sender', email: 'bob@example.com' } };
    await bobPage.getByRole('button', { name: 'Open again' }).click();
    await (await screens(bobPage)).getByText('No documents yet.').waitFor();
    problems.length = 0;

    // Software that is not on the list gets an empty frame.
    const before = opened;
    expect(before).toBeGreaterThanOrEqual(4);
    const stranger = await software(strangerPort);
    await until(() => problems.find(problem => problem.includes('frame-ancestors')));
    await stranger.waitForTimeout(500);
    // The page never ran: its one-time code was not used.
    expect(opened).toBe(before);
  } catch (error) {
    if (shots) for (const [index, page] of browser.contexts().flatMap(context => context.pages()).entries()) {
      writeFileSync(`${shots}/failure-${index}.txt`, (await Promise.all(page.frames().map(frame => frame.evaluate('document.body.innerText').catch(() => '')))).join('\n-----\n'));
      await shot(page, 'failure-' + index);
    }
    throw error;
  } finally {
    await browser.close();
    for (const server of servers) { server.closeAllConnections(); server.close(); }
    await f.close();
  }
}, 90_000);
