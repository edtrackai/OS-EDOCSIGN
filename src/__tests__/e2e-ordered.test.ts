import { expect, it } from 'vitest';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { databaseUrl } from '../store/__tests__/database.js';
import { integration } from './integration-fixture.js';
import { signingScenario } from '../../examples/outside-client/scenario.mjs';

it.skipIf(!databaseUrl)('signs two ordered invitations, verifies webhooks, isolation, hashes and sealed page', async () => {
  const f = await integration();
  try {
    const service = await f.start();
    const account = await f.account(service), other = await f.account(service);
    const completed = await signingScenario({ baseUrl: f.config.baseUrl, apiKey: account.apiKey, otherApiKey: other.apiKey,
      pdf: f.bytes, mailbox: f.mailbox, deliveries: () => f.deliveries, webhookUrl: 'https://example.com/hook' });
    const task = getDocument({ data: await account.client.download(completed.id, 'sealed') });
    try {
      const pdf = await task.promise;
      expect(pdf.numPages).toBe(2);
      const text = async (page: number) => (await (await pdf.getPage(page)).getTextContent()).items.map(item => 'str' in item ? item.str : '').join(' ');
      expect(await text(1)).not.toContain('First signer');
      const second = await text(2);
      for (const name of ['First signer', 'Second signer']) expect(second.split(name).length - 1).toBe(2);
    } finally { await task.destroy(); }
  } finally { await f.close(); }
}, 45_000);
