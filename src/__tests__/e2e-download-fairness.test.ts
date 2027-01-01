import { SENDER_CONFIRMATION } from '../contract/index.js';
import { expect, it, vi } from 'vitest';
import { databaseUrl } from '../store/__tests__/database.js';
import { integration, until } from './integration-fixture.js';
import * as storeModule from '../store/index.js';
import { signFromLink } from '../../examples/outside-client/client.mjs';

function read(link: string) {
  const url = new URL(link);
  return fetch(new URL('/link' + url.pathname + '/document', url.origin), {
    headers: { authorization: 'Bearer ' + new URLSearchParams(url.hash.slice(1)).get('t') },
  });
}

it.skipIf(!databaseUrl)('another signer in the same account reads a file while thirty link downloads are held', async () => {
  let blockedKey: string | undefined, reads = 0;
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  const create = storeModule.createPostgresBlobStore;
  const spy = vi.spyOn(storeModule, 'createPostgresBlobStore').mockImplementation(async config => {
    const store = await create(config);
    return { ...store, async readRange(accountId,key,offset,length) {
      if(key===blockedKey&&offset===0){reads++;await hold;}
      return store.readRange(accountId,key,offset,length);
    }};
  });
  const f = await integration();
  const downloads: Promise<Response>[] = [];
  try {
    const service = await f.start();
    const first=await f.account(service);
    const busy=await first.client.uploadPdf(f.bytes,'busy.pdf');
    const links:string[]=[];
    for(let i=0;i<15;i++){
      const r=await first.client.createRequest({
        documentId:busy.id,title:'Busy',senderName:'Sender',signers:[{key:'one',name:'Signer',email:'busy@example.com',order:1}],
        senderConfirmation:{version:SENDER_CONFIRMATION.version,accepted:true,confirmedBy:'Sender'},send:false,
      });
      links.push((await first.client.createPlacementSession(r.id)).url);
    }
    const request=await f.request(first.client,'free@example.com');
    const free=await until(()=>f.mailbox('free@example.com'));
    blockedKey=busy.id+'.presented';
    for(const link of links)downloads.push(read(link),read(link));
    await until(()=>reads===30?true:undefined);
    await signFromLink(free);
    await until(async()=>(await first.client.getRequest(request.id)).status==='completed'?true:undefined);
    expect(reads).toBe(30);
    release();
    for (const pending of downloads) {
      const response = await pending;
      expect(response.status).toBe(200);
      expect((await response.arrayBuffer()).byteLength).toBeGreaterThan(0);
    }
  } finally {
    release();
    await Promise.allSettled(downloads.map(pending => pending.then(response => response.arrayBuffer())));
    await f.close();
    spy.mockRestore();
  }
}, 45_000);
