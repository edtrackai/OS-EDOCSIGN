import { expect, it } from 'vitest';
import { databaseUrl } from '../store/__tests__/database.js';
import { integration, until } from './integration-fixture.js';
import { SENDER_CONFIRMATION, SigningViewSchema } from '../contract/index.js';

it.skipIf(!databaseUrl)('shows the other signer’s field positions and exact rendered name in the real view', async () => {
  const f = await integration();
  try {
    const service = await f.start();
    const { client } = await f.account(service);
    const doc = await client.uploadPdf(f.bytes, 'fields.pdf');
    const own = { signer: 'one', type: 'signature' as const, page: 1, x: 40, y: 100, width: 100, height: 40 };
    const other = { signer: 'two', type: 'signature' as const, page: 1, x: 160, y: 100, width: 100, height: 40 };
    const name = { signer: 'two', type: 'name' as const, page: 1, x: 160, y: 150, width: 160, height: 32 };
    await client.createRequest({
      documentId: doc.id, title: 'Test', senderName: 'Sender',
      signers: [{key:'one',name:'Signer',email:'one@example.com',order:1}, {key:'two',name:'م',email:'two@example.com',order:2}],
      placement: { mode: 'fields', fields: [own, other, name] },
      senderConfirmation: { version:SENDER_CONFIRMATION.version, accepted:true, confirmedBy:'Sender' },
    });
    const link = new URL(await until(() => f.mailbox('one@example.com')));
    const response = await fetch(new URL('/link' + link.pathname, link.origin), { headers: {authorization:'Bearer ' + new URLSearchParams(link.hash.slice(1)).get('t')} });
    expect(response.status).toBe(200);
    const view = SigningViewSchema.parse(await response.json());
    expect(view.fields).toHaveLength(1);
    expect(view.otherFields).toEqual([
      {type:'signature',page:1,x:160,y:100,width:100,height:40,signerName:'م'},
      {type:'name',page:1,x:160,y:150,width:160,height:32,signerName:'م',text:'[U+645]'},
    ]);
  } finally { await f.close(); }
}, 45_000);
