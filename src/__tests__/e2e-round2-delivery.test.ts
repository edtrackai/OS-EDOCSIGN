import { expect,it } from 'vitest';
import { databaseUrl } from '../store/__tests__/database.js';
import { integration } from './integration-fixture.js';
import { sha256, signingOutcomeFromLink } from '../../examples/outside-client/client.mjs';
import { completed,emailed,linkCall,open,refused,submit } from './round-two-fixture.js';

it.skipIf(!databaseUrl)('requires delivery and accepts a signature immediately after the last byte across restart',async()=>{
  const f=await integration();
  try{
    let service=await f.start();const {client}=await f.account(service);
    const request=await f.request(client);
    const link=await emailed(f,'signer@example.com','sign');const view=await open(link);
    await refused(await submit(link,view),409,'document_not_opened');
    expect((await client.getRequest(request.id)).signers[0]?.status).toBe('invited');
    expect((await client.evidence(request.id)).map(event=>event.type)).toContain('link_opened');
    await f.stop(service);service=await f.start();
    await refused(await submit(link,view),409,'document_not_opened');
    const response=await linkCall(link,'GET','/document');expect(response.status).toBe(200);
    const bytes=new Uint8Array(await response.arrayBuffer());
    // Submit first, before hashing, polling or waiting for any other response.
    const signed=await submit(link,view);expect(signed.status).toBe(204);
    expect(sha256(bytes)).toBe(view.documentSha256);
    const done=await completed(client,request.id);
    expect(await signingOutcomeFromLink(link)).toMatchObject({signerStatus:'signed',requestStatus:'completed',endedAt:done.completedAt,completionFailed:false});
    await refused(await linkCall(link,'GET','/document'),404,'link_invalid');
    const evidence=await client.evidence(request.id);
    expect(evidence.filter(event=>event.type==='document_delivered')).toHaveLength(1);
    expect(evidence.findIndex(event=>event.type==='document_delivered')).toBeLessThan(evidence.findIndex(event=>event.type==='signed'));
  }finally{await f.close();}
},45_000);
