import { expect, it, vi } from 'vitest';
import { SENDER_CONFIRMATION, SIGNER_CONSENT_VERSION, SigningViewSchema } from '../contract/index.js';
import { databaseUrl } from '../store/__tests__/database.js';
import { integration, until } from './integration-fixture.js';
import * as storeModule from '../store/index.js';

function call(link: string, method = 'GET', body?: unknown, suffix = '') {
  const url = new URL(link);
  return fetch(new URL('/link' + url.pathname + suffix, url.origin), {
    method,
    headers: {
      authorization: 'Bearer ' + new URLSearchParams(url.hash.slice(1)).get('t'),
      ...(body === undefined ? {} : {'content-type': 'application/json'}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

it.skipIf(!databaseUrl)('metadata and mutation link routes read no blobs and concurrent submissions accept exactly one', async () => {
  const reads: string[] = [];
  const create = storeModule.createPostgresBlobStore;
  const spy = vi.spyOn(storeModule, 'createPostgresBlobStore').mockImplementation(async config => {
    const store = await create(config);
    return {...store, async get(accountId, key, maxBytes) {
      reads.push(key);
      return store.get(accountId, key, maxBytes);
    },async readRange(accountId,key,offset,length){reads.push(key);return store.readRange(accountId,key,offset,length);}};
  });
  const f = await integration();
  try {
    const service = await f.start();
    const { client } = await f.account(service);
    const document = await client.uploadPdf(f.bytes, 'test.pdf');
    const request = await client.createRequest({
      documentId: document.id, title: 'Test document', senderName: 'Sender',
      signers: [
        {key:'one',name:'Signer',email:'one@example.com',order:1},
        {key:'two',name:'Other signer',email:'two@example.com',order:2},
      ],
      send: false,
      senderConfirmation: {version:SENDER_CONFIRMATION.version,accepted:true,confirmedBy:'Sender'},
    });
    const placement = (await client.createPlacementSession(request.id)).url;
    const openedPlacement = await call(placement);
    expect(openedPlacement.status).toBe(200);
    await openedPlacement.json();
    const saved = await call(placement, 'PUT', {revision:0,placement:{mode:'signature_page'}});
    expect(saved.status).toBe(200);
    await saved.json();
    await client.sendRequest(request.id);

    const first = await until(() => f.mailbox('one@example.com'));
    const opened = await call(first);
    expect(opened.status).toBe(200);
    const view = SigningViewSchema.parse(await opened.json());
    expect(view.documentSha256).toBe(document.presentedSha256);
    expect(reads).toEqual([]);
    const delivered = await call(first,'GET',undefined,'/document');
    expect(delivered.status).toBe(200);
    await delivered.arrayBuffer();
    expect(reads.length).toBeGreaterThan(0);
    reads.length=0;
    const body = {
      signature: {method:'typed',typedName:'Signer'},
      consent: {version:SIGNER_CONSENT_VERSION,accepted:true},
      documentSha256: document.presentedSha256, printedDate:new Date().toISOString().slice(0,10)+' UTC',
    };
    const wrong = await call(first,'POST',{...body,documentSha256:'0'.repeat(64)});
    expect(wrong.status).toBe(400);
    expect(await wrong.json()).toMatchObject({error:{code:'invalid_request'}});

    const submissions = await Promise.all(Array.from({length:16},()=>call(first,'POST',body)));
    expect(submissions.filter(response=>response.status===204)).toHaveLength(1);
    for (const response of submissions.filter(response=>response.status!==204)) {
      expect(response.status).toBe(404);
      expect(await response.json()).toMatchObject({error:{code:'link_invalid'}});
    }
    expect((await client.evidence(request.id)).filter(event=>event.type==='signed')).toHaveLength(1);

    // Decline the second invitation so that no sealing job reads the document.
    const second = await until(() => f.mailbox('two@example.com'));
    const openedSecond = await call(second);
    expect(openedSecond.status).toBe(200);
    await openedSecond.json();
    expect((await call(second,'POST',{reason:'Test decline'},'/decline')).status).toBe(204);
    expect((await client.getRequest(request.id)).status).toBe('declined');
    expect(reads).toEqual([]);
  } finally {
    await f.close();
    spy.mockRestore();
  }
}, 30_000);
