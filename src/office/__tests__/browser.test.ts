import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { databaseUrl } from '../../store/__tests__/database.js';
import { until } from '../../__tests__/integration-fixture.js';
import { sha256, signFromLink } from '../../../examples/outside-client/client.mjs';
import { officeBrowser } from './browser-fixture.js';

test.skipIf(!databaseUrl)('a person sends a document from inside other software and gets the signed file back', async () => {
  const b = await officeBrowser(), { f, client, state, pdf, shot, fill } = b;
  try {
    const page = await b.software();
    const office = await b.screens(page);
    await office.getByText('Example Ltd · Ann Sender').waitFor();
    await office.getByText('No documents yet.').waitFor();
    // The code is gone from the address and nothing private is stored.
    expect(await office.evaluate('[location.hash, JSON.stringify(sessionStorage), JSON.stringify(localStorage), document.cookie]')).toEqual(['', '{}', '{}', '']);

    // Mistakes are named beside the field, and nothing typed is lost.
    await office.getByRole('button', { name: 'New document' }).click();
    await office.getByRole('button', { name: 'Next: where they sign' }).click();
    await office.getByText('Choose a PDF file first.').waitFor();
    await office.getByLabel('PDF file, up to 20 MB').setInputFiles({ ...pdf, buffer: Buffer.from('not a pdf') });
    await fill(office, ['Ada Signer', 'ada@example']);
    await office.getByRole('button', { name: 'Next: where they sign' }).click();
    await office.getByText(/not a readable PDF/).waitFor();
    expect(await office.getByLabel('Full name').inputValue()).toBe('Ada Signer');
    await office.getByLabel('PDF file, up to 20 MB').setInputFiles(pdf);
    expect(await office.getByLabel('Title').inputValue()).toBe('Supply agreement 2027');
    await office.getByRole('button', { name: 'Next: where they sign' }).click();
    await office.getByText(/Person 1, email: /).waitFor();
    const wrong = office.getByLabel('Email address');
    expect([await wrong.getAttribute('aria-invalid'), await wrong.evaluate((node: any) => node === node.ownerDocument.activeElement)]).toEqual(['true', true]);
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
    // Correcting a detail keeps the boxes, and the old draft goes.
    await office.getByRole('button', { name: 'Change the details' }).click();
    await office.getByLabel('Title').fill('Supply agreement 2027 (final)');
    await office.getByRole('button', { name: 'Next: where they sign' }).click();
    await office.getByText('Title: Supply agreement 2027 (final)').waitFor();
    await office.getByText('Box 2: Ben Signer – signature, page 1').waitFor();
    expect((await client.listRequests()).data.map(request => request.status).sort()).toEqual(['draft', 'voided']);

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
    const request = (await client.listRequests()).data.find(each => each.status !== 'voided')!;
    await until(async () => (await client.getRequest(request.id)).status === 'completed' || undefined);
    await office.getByRole('button', { name: 'Refresh' }).click();
    const [download] = await Promise.all([page.waitForEvent('download'), office.getByRole('button', { name: 'Download: Signed document' }).click()]);
    // WebKit on Linux writes spaces as underscores.
    expect(download.suggestedFilename().replaceAll('_', ' ')).toBe('Supply agreement 2027 (final) (signed).pdf');
    expect(sha256(readFileSync(await download.path()))).toBe((await client.getRequest(request.id)).hashes.sealed);
    await office.getByText('What happened so far').click();
    await office.getByText(/: Sent \(Ann Sender\)/).waitFor();
    await shot(page, '5-finished');

    // Somebody else in the company sees nothing of it, a manager does.
    state.user = { person: { id: 'bob', name: 'Bob Sender', email: 'bob@example.com' } };
    const bob = await b.screens(await b.software());
    await bob.getByText('No documents yet.').waitFor();
    state.user = { person: { id: 'eve', name: 'Eve Manager', email: 'eve@example.com' }, role: 'manager' };
    const phone = await b.software({ width: 390 }), manager = await b.screens(phone);
    await manager.getByRole('button', { name: 'Supply agreement 2027 (final)' }).waitFor();
    await manager.getByText('2 of 2 signed').waitFor();
    await manager.getByText('Deleted before it was sent').waitFor();
    await shot(phone, '6-phone-list');
    await manager.getByRole('button', { name: 'New document' }).click();
    await shot(phone, '7-phone-new');
    // Nothing is wider than a phone.
    expect(await manager.evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth')).toBeLessThanOrEqual(0);

    // Only the two refusals above may show in the console. Firefox does not report those.
    const refusals = ['Failed to load resource: the server responded with a status of 422 (Unprocessable Entity)', 'Failed to load resource: the server responded with a status of 400 (Bad Request)'];
    expect(state.problems).toEqual(process.env.OFFICE_BROWSER === 'firefox' ? [] : refusals);
    state.problems.length = 0;

    // The session is ended by the software. The page says so, and opens again when asked.
    await client.endOfficeSessions('bob');
    const bobPage = bob.page();
    state.user = { person: { id: 'bob', name: 'Bob Sender', email: 'bob@example.com' } };
    await bob.getByRole('button', { name: 'Refresh' }).click();
    await bobPage.getByText('The signing screens were closed').waitFor();
    await bobPage.getByRole('button', { name: 'Open again' }).click();
    await (await b.screens(bobPage)).getByText('No documents yet.').waitFor();
    state.problems.length = 0;

    // Software that is not on the list gets an empty frame.
    const before = state.opened;
    expect(before).toBeGreaterThanOrEqual(4);
    const stranger = await b.software({ at: b.strangerPort });
    await until(() => state.problems.find(problem => problem.includes('frame-ancestors')));
    await stranger.waitForTimeout(500);
    // The page never ran: its one-time code was not used.
    expect(state.opened).toBe(before);
  } catch (error) { await b.failed('failure'); throw error; }
  finally { await b.close(); }
}, 90_000);
