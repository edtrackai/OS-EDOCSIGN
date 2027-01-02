import { mkdirSync } from 'node:fs';
import pg from 'pg';
import { chromium, firefox, webkit, type Page } from 'playwright-core';
import { integration, until } from '../../__tests__/integration-fixture.js';
import { server } from './fixture.js';

/** The page where people sign in by themselves, in a real browser. */
export async function signInBrowser() {
  const shots = process.env.OFFICE_SCREENSHOTS, f = await integration({ SIGN_IN: 'email' }), service = await f.start();
  const { id: accountId } = await service.keys.createAccount('Example Ltd'), problems: string[] = [];
  const other = { firefox, webkit }[process.env.OFFICE_BROWSER ?? ''];
  const browser = await (other ? other.launch() : chromium.launch({ ...(process.env.CHROME_EXECUTABLE ? { executablePath: process.env.CHROME_EXECUTABLE } : { channel: 'chrome' }), headless: true }));
  const shot = async (page: Page, name: string) => { if (shots) { mkdirSync(shots, { recursive: true }); await page.screenshot({ path: `${shots}/${name}.png`, fullPage: true }); } };
  return {
    f, service, accountId, browser, problems, shot,
    add: (name: string, email: string, role: 'sender' | 'manager' = 'sender') => service.members.add(accountId, { name, email, role }, server),
    async open({ width = 1280, dark = false } = {}) {
      const page = await (await browser.newContext({ viewport: { width, height: 900 }, colorScheme: dark ? 'dark' : 'light' })).newPage();
      page.setDefaultTimeout(8_000);
      page.on('pageerror', error => problems.push('error: ' + error.message));
      page.on('console', message => { if (message.type() === 'error' && !message.text().includes('status of 40')) problems.push(message.text()); });
      await page.goto(f.config.baseUrl + '/');
      return page;
    },
    /** As if the last confirmation by a device was an hour ago. */
    async old(memberId: string) {
      const admin = new pg.Client({ connectionString: f.db.adminUrl });
      await admin.connect();
      try { await admin.query("UPDATE esign.sign_ins SET data=data||jsonb_build_object('confirmedAt',$2::text) WHERE data->>'memberId'=$1", [memberId, new Date(Date.now() - 3_600_000).toISOString()]); } finally { await admin.end(); }
    },
    /** The code in the newest email to this address, after `before` emails. */
    code: async (email: string, before = 0) => /^[0-9A-Z]{5}-[0-9A-Z]{5}$/m.exec((await until(() => f.mail.slice(before).filter(message => message.to.email === email).at(-1))).text)![0],
    async close() { await browser.close(); await f.close(); },
  };
}
