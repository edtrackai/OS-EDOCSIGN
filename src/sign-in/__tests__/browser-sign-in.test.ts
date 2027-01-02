import { afterAll, beforeAll, expect, test } from 'vitest';
import { databaseUrl } from '../../store/__tests__/database.js';
import { signInBrowser } from './browser-fixture.js';

let b: Awaited<ReturnType<typeof signInBrowser>>;
beforeAll(async () => { if (databaseUrl) b = await signInBrowser(); }, 60_000);
afterAll(async () => { await b?.close(); }, 30_000);

test.skipIf(!databaseUrl)('a sender signs in with the keyboard on a phone, comes back to the page after it was loaded again, and signs out', async () => {
  await b.add('Ann Sender', 'ann@example.com');
  const page = await b.open({ width: 360 }), heading = page.getByRole('heading', { level: 1 });
  await page.getByRole('heading', { name: 'Sign in' }).waitFor();
  await page.getByText('Did you get a document to sign? Open the link in that email.').waitFor();
  await b.shot(page, 'sign-in-360');
  // Back to the page from another website. Some browsers show it as it was, and this page is loaded again.
  await Promise.all([page.waitForEvent('load'), page.evaluate("dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))")]);
  await page.getByText('Did you get a document to sign? Open the link in that email.').waitFor();
  // A browser that cannot do it says so, instead of doing nothing.
  await page.evaluate('delete window.PublicKeyCredential');
  await page.getByRole('button', { name: 'Sign in with this device' }).click();
  await page.getByText('This browser cannot sign in with a device.').waitFor();
  // Nothing typed.
  await page.getByRole('button', { name: 'Send me a code' }).press('Enter');
  await page.getByText('Write your email address first').waitFor();
  expect(await page.getByText('This browser cannot sign in with a device.').count()).toBe(0);
  await page.getByLabel('Your email address').fill('Ann@Example.com');
  await page.keyboard.press('Enter');
  await page.getByText('If this address can sign in here, a code is on its way. It works for 60 minutes.').waitFor();
  expect(page.url()).toBe(b.f.config.baseUrl + '/');
  const code = await b.code('ann@example.com');
  // The person looks at the email, and the phone loads the page again.
  await page.reload();
  await page.getByRole('heading', { name: 'Enter your code' }).waitFor();
  expect(await page.getByLabel('Your email address').inputValue()).toBe('Ann@Example.com');
  await page.getByLabel('Code from the email').fill('aaaaa-aaaaa');
  await page.keyboard.press('Enter');
  await page.getByText('This code does not work for this address. Check both, or ask for a new code.').waitFor();
  await b.shot(page, 'sign-in-wrong-code-360');
  await page.getByLabel('Code from the email').fill(code.toLowerCase().replace('-', ' '));
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'New document' }).waitFor();
  expect(await page.locator('#who').textContent()).toBe('Example Ltd · Ann Sender (ann@example.com)');
  await b.shot(page, 'sign-in-documents-360');
  // No script on the page can read any of this, and nothing of it is kept in the browser.
  expect(await page.evaluate('[document.cookie, JSON.stringify(sessionStorage), JSON.stringify(localStorage)]')).toEqual(['', '{}', '{}']);
  await page.reload();
  await page.getByRole('button', { name: 'New document' }).waitFor();
  const second = await page.context().newPage();
  await second.goto(b.f.config.baseUrl + '/');
  await second.getByRole('button', { name: 'New document' }).waitFor();
  await page.getByRole('button', { name: 'Sign out' }).press('Enter');
  await page.getByText('You are signed out.').waitFor();
  expect(await page.locator('#bar').isVisible()).toBe(false);
  // The other tab notices it at the next step.
  await second.getByRole('button', { name: 'Documents', exact: true }).click();
  await second.getByText('You were signed out. Sign in again to go on.').waitFor();
  await page.reload();
  await page.getByRole('heading', { name: 'Sign in' }).waitFor();
  expect(await heading.textContent()).toBe('Sign in');
  expect(b.problems).toEqual([]);
}, 50_000);

test.skipIf(!databaseUrl)('two people with one browser: the page of the first says that they were signed out, and nothing they began goes on under the other name', async () => {
  await b.add('Dan Sender', 'dan@example.com'); await b.add('Eve Sender', 'eve@example.com');
  const page = await b.open(), sent: string[] = [];
  page.context().on('request', request => { if (request.method() === 'POST' && new URL(request.url()).pathname === '/office/requests') sent.push(request.url()); });
  const enter = async (tab: typeof page, email: string) => {
    const before = b.f.mail.length;
    await tab.getByLabel('Your email address').fill(email);
    await tab.getByRole('button', { name: 'Send me a code' }).click();
    await tab.getByRole('heading', { name: 'Enter your code' }).waitFor();
    await tab.getByLabel('Code from the email').fill(await b.code(email, before));
    await tab.getByRole('button', { name: 'Sign in' }).click();
    await tab.getByRole('button', { name: 'New document' }).waitFor();
  };
  // A second tab, where nobody signed in yet.
  const other = await page.context().newPage();
  other.setDefaultTimeout(8_000);
  await other.goto(b.f.config.baseUrl + '/');
  await enter(page, 'dan@example.com');
  await page.getByRole('button', { name: 'New document' }).click();
  await page.getByLabel('Title').fill('Private contract of Dan');
  await enter(other, 'eve@example.com');
  // Dan goes on in his tab.
  await page.getByRole('button', { name: 'Documents', exact: true }).click();
  await page.getByText('You were signed out. Sign in again to go on.').waitFor();
  expect(await page.locator('#bar').isVisible()).toBe(false);
  // The same person finds the work again.
  await enter(page, 'dan@example.com');
  await page.getByRole('button', { name: 'New document' }).click();
  await page.getByText('The document you started is still here.').waitFor();
  expect(await page.getByLabel('Title').inputValue()).toBe('Private contract of Dan');
  await other.getByRole('button', { name: 'Documents', exact: true }).click();
  await other.getByText('You were signed out. Sign in again to go on.').waitFor();
  // Eve signs in on the very page of Dan, and finds nothing of it.
  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.getByText('You are signed out.').waitFor();
  await enter(page, 'eve@example.com');
  await page.getByText('Eve Sender (eve@example.com)').waitFor();
  await page.getByRole('button', { name: 'New document' }).click();
  await page.getByLabel('Title').waitFor();
  expect(await page.getByLabel('Title').inputValue()).toBe('');
  expect(await page.getByText('The document you started is still here.').count()).toBe(0);
  // Dan signs in in the other tab and closes it. Somebody signs out on the page of Eve, and then nobody is signed in here any more.
  await enter(other, 'dan@example.com');
  await other.close();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.getByText('You are signed out.').waitFor();
  const next = await page.context().newPage();
  await next.goto(b.f.config.baseUrl + '/');
  await next.getByRole('heading', { name: 'Sign in' }).waitFor();
  expect(await next.locator('#bar').isVisible()).toBe(false);
  expect((await page.context().cookies()).filter(({ name }) => name === 'osedocsign-sign-in')).toEqual([]);
  expect(sent).toEqual([]);
  expect(b.problems).toEqual([]);
}, 50_000);

test.skipIf(!databaseUrl)('the page does not show inside another one, and somebody else who signs in on the same page sees nothing of the first', async () => {
  await b.add('Bob Sender', 'bob@example.com'); await b.add('Cy Sender', 'cy@example.com');
  const page = await b.open({ dark: true });
  const enter = async (email: string) => {
    const before = b.f.mail.length;
    await page.getByLabel('Your email address').fill(email);
    await page.getByRole('button', { name: 'Send me a code' }).click();
    await page.getByRole('heading', { name: 'Enter your code' }).waitFor();
    await page.getByLabel('Code from the email').fill(await b.code(email, before));
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.getByRole('button', { name: 'New document' }).waitFor();
  };
  await enter('bob@example.com');
  expect(await page.locator('#who').textContent()).toContain('Bob Sender');
  await b.shot(page, 'sign-in-documents-dark');
  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.getByText('You are signed out.').waitFor();
  await enter('cy@example.com');
  expect(await page.locator('#who').textContent()).toBe('Example Ltd · Cy Sender (cy@example.com)');
  expect(await page.getByRole('button', { name: 'Sign out' }).count()).toBe(1);
  const outside = await page.context().newPage();
  await outside.route('http://app.example.com/', route => route.fulfill({ contentType: 'text/html', body: `<iframe src="${b.f.config.baseUrl}/"></iframe>` }));
  const asked: string[] = [];
  outside.on('request', request => { asked.push(new URL(request.url()).pathname); });
  await outside.goto('http://app.example.com/');
  await outside.waitForTimeout(1000);
  // The browser refused the page, so nothing of it was loaded.
  expect(asked.filter(path => path.startsWith('/assets/'))).toEqual([]);
  await outside.goto(b.f.config.baseUrl + '/');
  await outside.getByRole('button', { name: 'New document' }).waitFor();
  expect(asked.filter(path => path.startsWith('/assets/')).length).toBeGreaterThan(0);
}, 50_000);
