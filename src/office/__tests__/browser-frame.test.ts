import { expect, test } from 'vitest';
import { databaseUrl } from '../../store/__tests__/database.js';
import { officeBrowser } from './browser-fixture.js';

test.skipIf(!databaseUrl)('a page that may not show the screens says which setting is missing, and no other page does', async () => {
  const b = await officeBrowser();
  const sentence = 'OFFICE_FRAME_ORIGINS';
  try {
    const allowed = await b.software(), stranger = await b.software({ at: b.strangerPort });
    await b.screens(allowed);

    // A browser shows a grey face here. The sentence stands in its place, with the address to add and nothing about the service.
    const said = stranger.getByRole('alert');
    await said.waitFor();
    expect(await said.textContent()).toContain(`add http://localhost:${b.strangerPort} to the setting ${sentence}`);
    expect(await said.textContent()).not.toContain(b.f.config.baseUrl);
    expect(await stranger.locator('iframe').isVisible()).toBe(false);
    expect(b.state.opened).toBe(1);

    // A service from before 0.17.0 does not say in the link that its screens tell when they are there. So nothing can be known.
    const old = await b.browser.newPage();
    await old.route('**/signing-link', async route => {
      const response = await route.fetch(), { url } = await response.json();
      expect(url).toContain('&tells=1');
      await route.fulfill({ response, json: { url: url.replace('&tells=1', '') } });
    });
    // And on a slow connection the sentence goes away again when the screens come.
    const slow = await b.browser.newPage();
    let release = () => {};
    const held = new Promise<void>(resolve => { release = resolve; });
    await slow.route(/\/office\.js$/, async route => { await held; await route.continue(); });
    for (const [page, port] of [[old, b.strangerPort], [slow, b.port]] as const) {
      await page.goto(`http://localhost:${port}/`);
      await page.getByRole('button', { name: 'Documents to sign' }).click();
    }
    await slow.getByText(sentence).waitFor({ timeout: 10_000 });
    expect(await slow.locator('iframe').isVisible()).toBe(false);
    release();
    await slow.frameLocator('iframe').getByRole('button', { name: 'New document' }).waitFor({ timeout: 15_000 });
    expect(await slow.getByText(sentence).count()).toBe(0);
    expect(await slow.locator('iframe').isVisible()).toBe(true);
    // By now all the others are open for longer than that as well.
    expect(await old.getByText(sentence).count()).toBe(0);
    expect(await allowed.getByText(sentence).count()).toBe(0);
    expect(await allowed.locator('iframe').isVisible()).toBe(true);
  } catch (error) { await b.failed('frame'); throw error; }
  finally { await b.close(); }
}, 90_000);
