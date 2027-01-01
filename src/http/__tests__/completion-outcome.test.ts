import { expect, it } from 'vitest';
import { databaseUrl } from '../../store/__tests__/database.js';
import { integration, until } from '../../__tests__/integration-fixture.js';

it.skipIf(!databaseUrl)('an API cancellation using the sealing-failure prefix remains an ordinary cancellation', async () => {
  const f = await integration();
  try {
    const service = await f.start();
    const { client } = await f.account(service);
    const request = await f.request(client);
    const link = new URL(await until(() => f.mailbox('signer@example.com')));
    const token = new URLSearchParams(link.hash.slice(1)).get('t');
    await client.voidRequest(request.id, 'Sealing failed: test');
    const notice = await until(() => f.mail.find(m => m.text.includes('The signing request has ended') || m.text.includes('was cancelled')));
    expect(notice.text).toContain('was cancelled');
    expect(notice.text).not.toContain('We could not produce a signed PDF');
    const response = await fetch(f.config.baseUrl + '/link/sign/' + request.id + '/outcome', { headers: { authorization: 'Bearer ' + token } });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ requestStatus: 'voided', completionFailed: false, endedAt: expect.any(String) });
    expect((await client.evidence(request.id)).find(e => e.type === 'voided')).toMatchObject({ apiKeyId: expect.any(String), reason: 'Sealing failed: test' });
  } finally { await f.close(); }
}, 20_000);
