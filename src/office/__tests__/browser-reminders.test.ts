import pg from 'pg';
import { afterAll, beforeAll, expect, test } from 'vitest';
import type { Frame } from 'playwright-core';
import { databaseUrl } from '../../store/__tests__/database.js';
import { until } from '../../__tests__/integration-fixture.js';
import { officeBrowser } from './browser-fixture.js';

// Reminders as a sender meets them: one choice before sending, and one button afterwards.
let b: Awaited<ReturnType<typeof officeBrowser>>;
beforeAll(async () => { if (databaseUrl) b = await officeBrowser(); }, 60_000);
afterAll(async () => { await b?.close(); }, 30_000);
const check = (name: string, run: () => Promise<void>) => test.skipIf(!databaseUrl)(name, async () => {
  try { await run(); } catch (error) { await b.failed(name.replace(/\W+/g, '-').slice(0, 40)); throw error; }
}, 50_000);
const remind = (office: Frame) => office.getByRole('combobox', { name: 'Remind people who have not signed' });
const chosen = (office: Frame) => remind(office).evaluate((select: any) => select.selectedOptions[0].textContent);
const send = async (office: Frame) => {
  await office.getByText(/^Page 1 of \d+\. \d+ unread/).first().waitFor();
  await office.getByRole('checkbox').check();
  await office.getByRole('button', { name: 'Send to Ada Signer' }).click();
  await office.getByText('Sent. Each person').waitFor();
};

check('a sender chooses reminders before sending, sees the next one, and stops and starts them with the keyboard', async () => {
  // A phone of 360, and the frame is a little narrower.
  const page = await b.software({ width: 360 }), office = await b.screens(page);
  const draft = await b.draft(office, 'Reminded', 'reminded@example.com');
  expect(await chosen(office)).toBe('Every 3 days, at most 5 times');
  expect(await remind(office).locator('option').allTextContents()).toEqual(['Never', 'Every 2 days, at most 5 times', 'Every 3 days, at most 5 times', 'Every week, at most 5 times']);
  await remind(office).focus();
  await page.keyboard.press('ArrowDown');
  expect(await chosen(office)).toBe('Every week, at most 5 times');
  await office.getByText(/^Page 1 of \d+\. \d+ unread/).first().waitFor();
  await b.shot(page, 'reminders-check-360');
  // The choice stays when something else is corrected, in the same draft and in the one that replaces it.
  await office.getByRole('button', { name: 'Change where they sign' }).click();
  await office.getByRole('button', { name: 'Add a signature page at the end' }).click();
  await office.getByText('Nothing has been sent yet').waitFor();
  expect(await chosen(office)).toBe('Every week, at most 5 times');
  await office.getByRole('button', { name: 'Change the details' }).click();
  await office.getByLabel('Days to sign (1 to 90)').fill('7');
  await office.getByRole('button', { name: 'Next: where they sign' }).click();
  await office.getByText('Nothing has been sent yet').waitFor();
  expect(await chosen(office)).toBe('Every week, at most 5 times');
  const tooShort = office.getByText('The time to sign ends before the first reminder');
  await tooShort.waitFor();
  await remind(office).focus();
  await b.shot(page, 'reminders-too-short-360');
  await remind(office).selectOption('3');
  await until(async () => await tooShort.count() === 0 || undefined);
  // The days count from the moment when the mail server takes the invitation, and until then the screen says that.
  const counted = 'Next reminder: every 3 days, counted from when the email with the link goes out';
  const free = b.f.holdMail();
  await send(office);
  await office.getByText(counted).waitFor();
  free();
  const { id } = (await b.client.listRequests()).data.find(request => request.title === 'Reminded' && request.id !== draft.id)!;
  const planned = await until(async () => (await b.client.getRequest(id)).reminders?.nextAt || undefined);
  expect(Math.abs(Date.parse(planned) - Date.now() - 3 * 86_400_000)).toBeLessThan(60_000);
  await office.getByRole('button', { name: 'Refresh' }).click();
  const words = await office.evaluate((at: string) => new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }), planned);
  await office.getByText('Next reminder: ' + words).waitFor();
  await b.shot(page, 'reminders-sent-360');
  expect(await office.evaluate('document.documentElement.scrollWidth <= document.documentElement.clientWidth')).toBe(true);
  // New links start the days again. The last ones have to be a minute old.
  const admin = new pg.Client({ connectionString: b.f.db.adminUrl });
  await admin.connect();
  try { await admin.query("UPDATE esign.evidence SET data=jsonb_set(data,'{occurredAt}',to_jsonb($2::text)) WHERE request_id=$1 AND data->>'type'='sent'", [id, new Date(Date.now() - 120_000).toISOString()]); }
  finally { await admin.end(); }
  const freeAgain = b.f.holdMail();
  await office.getByRole('button', { name: 'Send the links again' }).click();
  await office.getByText('New links are on their way').waitFor();
  await office.getByText(counted).waitFor();
  freeAgain();
  await until(async () => (await b.client.getRequest(id)).reminders?.nextAt || undefined);
  await office.getByRole('button', { name: 'Stop reminders' }).focus();
  await page.keyboard.press('Enter');
  await office.getByText('Reminders are off. Nobody gets one any more.').waitFor();
  await office.getByText('Next reminder: none, reminders are off').waitFor();
  expect((await b.client.getRequest(id)).reminders).toBeNull();
  await office.getByRole('button', { name: 'Remind every 3 days' }).focus();
  await b.shot(page, 'reminders-off-360');
  await page.keyboard.press('Enter');
  await office.getByText('Reminders are on. Whoever has not signed gets one every 3 days, at most 5.').waitFor();
  expect((await b.client.getRequest(id)).reminders).toMatchObject({ everyDays: 3 });
  expect(b.state.problems).toEqual([]);
});

check('a template starts with never, keeps what a manager chose, and software can have another number', async () => {
  b.state.user = { person: { id: 'mia', name: 'Mia Manager', email: 'mia@example.com' }, role: 'manager' };
  const page = await b.software(), office = await b.screens(page);
  await office.getByRole('button', { name: 'Templates' }).click();
  await office.getByRole('button', { name: 'Make a template' }).click();
  await office.getByLabel('Name of the template').fill('Reminding');
  await office.getByLabel('PDF file, up to 20 MB').setInputFiles(b.pdf);
  await office.getByLabel('What this person is').fill('Tenant');
  expect(await chosen(office)).toBe('Never');
  await remind(office).selectOption('7');
  await office.getByRole('button', { name: 'Next: where they sign' }).click();
  await office.getByRole('button', { name: 'Add a signature page at the end' }).click();
  await office.getByText('Remind people who have not signed: every week').waitFor();
  await office.getByRole('button', { name: 'Save the template' }).click();
  await office.getByText('Saved as version 1').waitFor();
  const use = async (email: string) => {
    await office.getByRole('button', { name: 'Use it for a document' }).click();
    await office.getByLabel('Full name').fill('Ada Signer');
    await office.getByLabel('Email address').fill(email);
    await office.getByRole('button', { name: 'Next: check and send' }).click();
    await office.getByText('Nothing has been sent yet').waitFor();
  };
  await use('weekly@example.com');
  expect(await chosen(office)).toBe('Every week, at most 5 times');
  await remind(office).focus();
  await b.shot(page, 'reminders-check-1280');
  // Software that keeps the same template without reminders, or with a number that is not in the list.
  const template = (await b.client.listTemplates()).find(each => each.name === 'Reminding')!;
  const { documentId, title, roles } = await b.client.getTemplate(template.id);
  for (const [version, remindEveryDays, expected] of [[1, null, 'Never'], [2, 5, 'Every 5 days, at most 5 times']] as const) {
    await b.client.saveTemplate(template.id, { name: 'Reminding', documentId, title, roles, remindEveryDays, baseVersion: version });
    await office.getByRole('button', { name: 'Templates' }).click();
    await office.getByRole('button', { name: 'Reminding', exact: true }).click();
    await use(`version${version}@example.com`);
    expect(await chosen(office)).toBe(expected);
  }
  await send(office);
  await until(async () => (await b.client.listRequests()).data.find(request => request.signers[0]!.email === 'version2@example.com')?.reminders?.nextAt || undefined);
  expect(b.state.problems).toEqual([]);
  b.state.user = { person: { id: 'ann', name: 'Ann Sender', email: 'ann@example.com' } };
});
