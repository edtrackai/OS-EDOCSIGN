import { expect, test } from 'vitest';
import { integration } from '../../__tests__/integration-fixture.js';
import { ACCOUNT_ROUTES, API_ROUTES, ApiScopeSchema, type ApiRouteName } from '../../contract/index.js';
import { createClient } from '../../../examples/outside-client/client.mjs';
import { databaseUrl } from '../../store/__tests__/database.js';

test.skipIf(!databaseUrl)('in a closed account every call that starts something says so, and everything can still be read', async () => {
  const f = await integration();
  try {
    const service = await f.start(), product = await service.keys.createAccount('Product');
    const apiKey = (await service.keys.createKey({ accountId: product.id, label: 'Product', scopes: [...ApiScopeSchema.options], expiresAt: null })).plaintext;
    const client = createClient({ baseUrl: f.config.baseUrl, apiKey }), its = createClient({ baseUrl: f.config.baseUrl, apiKey, account: 'customer-1' });
    const { id } = await client.saveAccount('customer-1', 'Customer');
    const document = await its.uploadPdf(f.bytes, 'a.pdf');
    await client.closeAccount('customer-1', 'finish');
    const wrong = [];
    for (const name of Object.keys(API_ROUTES) as ApiRouteName[]) {
      if (ACCOUNT_ROUTES.has(name)) continue;
      const { method, path } = API_ROUTES[name];
      const response = await fetch(f.config.baseUrl + path.replace(/:(\w+)Id/g, (_, kind: string) => ({ document: 'doc', request: 'req', template: 'tpl', batch: 'bat', endpoint: 'whe' })[kind] + '_' + 'a'.repeat(26)).replace(':file', 'sealed'), { method, headers: { authorization: 'Bearer ' + apiKey, 'x-signing-account': 'customer-1', 'content-type': 'application/json', 'idempotency-key': name }, ...(method === 'GET' || method === 'DELETE' ? {} : { body: '{}' }) });
      const code = response.ok ? null : (await response.json() as { error: { code: string } }).error.code;
      const ends = ['voidRequest', 'stopBatch', 'endOfficeSessions', 'deleteWebhookEndpoint'].includes(name);
      if ((code === 'account_closed') !== (method !== 'GET' && !ends)) wrong.push([name, code]);
    }
    expect(wrong).toEqual([]);
    expect((await its.documentFile(document.id)).length).toBeGreaterThan(100);
    await expect(client.saveAccount('customer-1', 'Customer')).rejects.toMatchObject({ status: 409, code: 'account_closed' });
    expect(await client.getAccount(id)).toEqual(await client.getAccount('customer-1'));
    // Another customer notices nothing, and the account of the key itself cannot be named here.
    await client.saveAccount('customer-2', 'Another');
    await createClient({ baseUrl: f.config.baseUrl, apiKey, account: 'customer-2' }).uploadPdf(f.bytes, 'c.pdf');
    await expect(client.closeAccount(product.id, 'cancel')).rejects.toMatchObject({ code: 'account_unknown' });
    await client.reopenAccount('customer-1');
    expect((await its.uploadPdf(f.bytes, 'b.pdf')).id).toMatch(/^doc_/);
  } finally { await f.close(); }
}, 40_000);
