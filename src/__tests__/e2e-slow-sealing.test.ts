import { expect, it, vi } from 'vitest';
import { databaseUrl } from '../store/__tests__/database.js';
import { integration, until } from './integration-fixture.js';
import { SENDER_CONFIRMATION } from '../contract/index.js';
import * as pdfModule from '../pdf/index.js';
import { signFromLink } from '../../examples/outside-client/client.mjs';

it.skipIf(!databaseUrl)('another account can upload, send and complete while sealing is paused', async () => {
  const create = pdfModule.createPdfEngine;
  let entered = false;
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  const spy = vi.spyOn(pdfModule, 'createPdfEngine').mockImplementation(() => {
    const engine = create();
    return { ...engine, async seal(input) {
      if (input.title === 'Slow document') { entered = true; await hold; }
      return engine.seal(input);
    }};
  });
  const f = await integration();
  try {
    const service = await f.start();
    const { client } = await f.account(service);
    const other = await f.account(service);
    const doc = await client.uploadPdf(f.bytes, 'slow.pdf');
    const slow = await client.createRequest({
      documentId: doc.id, title: 'Slow document', senderName: 'Sender',
      signers: [{key:'one',name:'Signer',email:'slow@example.com',order:1}],
      senderConfirmation: {version:SENDER_CONFIRMATION.version,accepted:true,confirmedBy:'Sender'},
    });
    await signFromLink(await until(() => f.mailbox('slow@example.com')));
    await until(() => entered ? true : undefined);
    expect((await client.getRequest(slow.id)).status).toBe('completing');
    const quick = await f.request(other.client, 'quick@example.com');
    await signFromLink(await until(() => f.mailbox('quick@example.com')));
    await until(async () => (await other.client.getRequest(quick.id)).status === 'completed' ? true : undefined);
    expect((await client.getRequest(slow.id)).status).toBe('completing');
    release();
    await until(async () => (await client.getRequest(slow.id)).status === 'completed' ? true : undefined);
  } finally { release(); await f.close(); spy.mockRestore(); }
}, 45_000);
