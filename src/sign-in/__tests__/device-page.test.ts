import { afterAll, beforeAll, expect, test } from 'vitest';
import type { Page } from 'playwright-core';
import { databaseUrl } from '../../store/__tests__/database.js';
import { signInBrowser } from './browser-fixture.js';

// Only Chrome has a device that a test can use. browser-sign-in.test.ts runs in the others too.
let b: Awaited<ReturnType<typeof signInBrowser>>;
beforeAll(async () => { if (databaseUrl) b = await signInBrowser(); }, 60_000);
afterAll(async () => { await b?.close(); }, 30_000);

async function virtualDevice(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
  return {
    /** Whether the finger, face or PIN is right. */
    verified: (isUserVerified: boolean) => cdp.send('WebAuthn.setUserVerified', { authenticatorId, isUserVerified }),
    keys: async () => (await cdp.send('WebAuthn.getCredentials', { authenticatorId })).credentials,
  };
}

test.skipIf(!databaseUrl)('a manager sets up a phone with the setup code and signs in with it from then on, without an address', async () => {
  const { setupCode } = await b.add('Mia Manager', 'mia@example.com', 'manager'), page = await b.open({ width: 360 }), device = await virtualDevice(page);
  await page.getByLabel('Your email address').fill('mia@example.com');
  await page.keyboard.press('Enter');
  await page.getByLabel('Code from the email').fill(await b.code('mia@example.com'));
  await page.keyboard.press('Enter');
  await page.getByRole('heading', { name: 'Set up this device' }).waitFor();
  await b.shot(page, 'sign-in-set-up-360');
  // Loaded again in between, the page knows where the person was. The screens stay shut.
  await page.reload();
  await page.getByRole('heading', { name: 'Set up this device' }).waitFor();
  expect(await page.locator('#bar').isVisible()).toBe(false);
  await page.getByLabel('Setup code').fill('AAAAA-AAAAA');
  await page.keyboard.press('Enter');
  await page.getByText('This setup code does not work.').waitFor();
  expect(await device.keys()).toHaveLength(0);
  // Wrong finger, and then the right one.
  await device.verified(false);
  await page.getByLabel('Setup code').fill(setupCode!);
  await page.keyboard.press('Enter');
  await page.getByText(/Nothing happened: it was cancelled|The device could not do this/).waitFor();
  await device.verified(true);
  await page.getByLabel('Setup code').press('Enter');
  await page.getByRole('button', { name: 'New document' }).waitFor();
  expect(await page.locator('#who').textContent()).toBe('Example Ltd · Mia Manager (mia@example.com) (manager)');
  expect(await device.keys()).toEqual([expect.objectContaining({ isResidentCredential: true, rpId: 'localhost' })]);
  await b.shot(page, 'sign-in-manager-360');

  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.getByText('You are signed out.').waitFor();
  await b.shot(page, 'sign-in-with-device-360');
  await device.verified(false);
  await page.getByRole('button', { name: 'Sign in with this device' }).press('Enter');
  await page.getByText('Nothing happened: it was cancelled').waitFor();
  await device.verified(true);
  await page.getByRole('button', { name: 'Sign in with this device' }).press('Enter');
  await page.getByRole('button', { name: 'New document' }).waitFor();
  await page.reload();
  await page.getByRole('button', { name: 'New document' }).waitFor();

  // A device that was taken away still has its key, and is told what to do.
  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.getByText('You are signed out.').waitFor();
  const [mia] = (await b.service.members.list(b.accountId)).filter(({ name }) => name === 'Mia Manager');
  await b.service.members.newDevice(b.accountId, mia!.id, { memberId: null, ip: null, userAgent: null });
  await page.getByRole('button', { name: 'Sign in with this device' }).click();
  await page.getByText('This device cannot sign in here. If it is new or was replaced, sign in with a code by email and a setup code.').waitFor();
  expect(b.problems).toEqual([]);
}, 60_000);

test.skipIf(!databaseUrl)('a manager looks after the people with the keyboard on a phone: adds, confirms, passes the code on, changes and removes', async () => {
  const { setupCode } = await b.add('Pat Manager', 'pat@example.com', 'manager'), page = await b.open({ width: 360 }), device = await virtualDevice(page);
  await page.getByLabel('Your email address').fill('pat@example.com');
  await page.keyboard.press('Enter');
  await page.getByLabel('Code from the email').fill(await b.code('pat@example.com'));
  await page.keyboard.press('Enter');
  await page.getByLabel('Setup code').fill(setupCode!);
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'People' }).press('Enter');
  const row = (name: string) => page.locator('.people > li').filter({ hasText: name });
  await row('Pat Manager (you)').getByText('1 device').waitFor();
  // Nobody can lock themselves out by mistake here.
  expect(await row('Pat Manager (you)').getByRole('button').allTextContents()).toEqual(['Set up another device']);
  await b.shot(page, 'people-360');
  // What is missing is said next to the form, and nothing is lost.
  await page.getByLabel('Name').fill('Ola Sender');
  await page.keyboard.press('Enter');
  await page.getByRole('alert').filter({ hasText: /email/i }).waitFor();
  await page.getByLabel('Email address').fill('ola@example.com');
  await page.keyboard.press('Enter');
  await page.getByText('Ola Sender can sign in now at ' + b.f.config.baseUrl + ' with the address ola@example.com.').waitFor();

  const question = row('Ola Sender').getByRole('button', { name: 'Remove' });
  await question.press('Enter');
  await row('Ola Sender').getByRole('button', { name: 'Keep this person' }).press('Enter');
  // Ten minutes later the device is asked for again. A wrong finger changes nothing.
  const pat = (await b.service.members.list(b.accountId)).find(({ name }) => name === 'Pat Manager')!;
  await b.old(pat.id);
  await device.verified(false);
  const first = row('Ola Sender').getByRole('button', { name: 'Make manager' });
  await first.press('Enter');
  await b.shot(page, 'people-question-360');
  await row('Ola Sender').getByRole('button', { name: 'Yes, make manager' }).press('Enter');
  await page.getByRole('button', { name: 'Confirm with this device' }).press('Enter');
  await page.getByText('Nothing happened: it was cancelled').waitFor();
  expect((await b.service.members.list(b.accountId)).find(({ name }) => name === 'Ola Sender')!.role).toBe('sender');
  await device.verified(true);
  await row('Ola Sender').getByRole('button', { name: 'Yes, make manager' }).press('Enter');
  await page.getByRole('button', { name: 'Confirm with this device' }).waitFor();
  // Only the question is there: nothing about the try before, and nothing that says to wait.
  expect((await page.getByRole('alert').allTextContents()).join('')).toBe('');
  await b.shot(page, 'people-confirm-360');
  await page.getByRole('button', { name: 'Confirm with this device' }).press('Enter');
  await page.getByRole('heading', { name: 'Setup code for Ola Sender' }).waitFor();
  expect(await page.locator('.setup-code').textContent()).toMatch(/^[0-9A-Z]{5}-[0-9A-Z]{5}$/);
  await b.shot(page, 'people-code-360');
  await page.getByRole('button', { name: 'I have passed it on' }).press('Enter');
  await row('Ola Sender').getByText('no device yet').waitFor();

  await row('Ola Sender').getByRole('button', { name: 'Remove' }).press('Enter');
  await row('Ola Sender').getByText('Links that were already sent for signing go on working.').waitFor();
  await row('Ola Sender').getByRole('button', { name: 'Yes, remove' }).press('Enter');
  await page.getByText('Ola Sender was removed.').waitFor();
  expect(await row('Ola Sender').count()).toBe(0);
  // Another manager signs in in a second tab. The device must not become theirs from this page.
  const { memberId, setupCode: other } = await b.add('Quin Manager', 'quin@example.com', 'manager'), cookies = await page.context().cookies();
  const guest = await b.open();
  await virtualDevice(guest);
  await guest.getByLabel('Your email address').fill('quin@example.com');
  await guest.keyboard.press('Enter');
  await guest.getByLabel('Code from the email').fill(await b.code('quin@example.com'));
  await guest.keyboard.press('Enter');
  await guest.getByLabel('Setup code').fill(other!);
  await guest.keyboard.press('Enter');
  await guest.getByRole('button', { name: 'People' }).waitFor();
  await page.context().addCookies(await guest.context().cookies());
  await row('Pat Manager').getByRole('button', { name: 'Set up another device' }).press('Enter');
  await page.getByText('Somebody else signed in with this browser in the meantime. Load this page again.').waitFor();
  expect((await b.service.members.list(b.accountId)).find(({ id }) => id === memberId)!.devices).toBe(1);
  await page.context().addCookies(cookies);
  // The device that is set up already is not taken twice.
  await row('Pat Manager').getByRole('button', { name: 'Set up another device' }).press('Enter');
  await page.getByText('This device is already set up for you.').waitFor();
  expect(b.problems).toEqual([]);
}, 60_000);
