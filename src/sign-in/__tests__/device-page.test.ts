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
