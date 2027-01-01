import { expect, it } from 'vitest';
import { databaseUrl } from '../store/__tests__/database.js';
import { integration, until } from './integration-fixture.js';
import { signFromLink, sha256 } from '../../examples/outside-client/client.mjs';

it.skipIf(!databaseUrl)('resumes queued sealing after service restart', async () => {
  const f = await integration();
  try {
    const first = await f.start();
    const { client } = await f.account(first);
    const request = await f.request(client);
    const link = await until(() => f.mailbox('signer@example.com'));
    await f.stop(first);
    const paused = await f.start(false);
    await signFromLink(link);
    expect((await client.getRequest(request.id)).status).toBe('completing');
    await f.stop(paused);
    await f.start();
    const completed = await until(async () => { const value = await client.getRequest(request.id); return value.status === 'completed' ? value : undefined; });
    expect(sha256(await client.download(request.id, 'sealed'))).toBe(completed.hashes.sealed);
  } finally { await f.close(); }
}, 45_000);
