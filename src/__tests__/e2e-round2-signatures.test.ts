import { expect,it } from 'vitest';
import { databaseUrl } from '../store/__tests__/database.js';
import { integration } from './integration-fixture.js';
import { completed,create,deliver,drawing,drawInput,emailed,open,refused,signer,submit } from './round-two-fixture.js';
import { sha256 } from '../../examples/outside-client/client.mjs';
import { measurePdf } from '../../examples/outside-client/pdf-measurements.mjs';

it.skipIf(!databaseUrl)('refuses a different unconfirmed name, a one-dot PNG and block characters, and records exact marks',async()=>{
  const f=await integration();
  try{
    let service=await f.start();const {client}=await f.account(service);
    const doc=await client.uploadPdf(f.bytes,'agreement.pdf');
    const request=await create(client,doc.id,[signer('one@example.com','First signer'),signer('two@example.com','Second signer',2,'two')]);
    const first=await emailed(f,'one@example.com','sign');const firstView=await open(first);await deliver(first,firstView);
    await refused(await submit(first,firstView,{method:'typed',typedName:'Different name'}),422,'typed_name_differs');
    await refused(await submit(first,firstView,{method:'typed',typedName:'████████',nameDifferenceAccepted:true}),400,'invalid_request');
    expect((await submit(first,firstView,{method:'typed',typedName:'Different name',nameDifferenceAccepted:true})).status).toBe(204);
    await f.stop(service);service=await f.start();
    const second=await emailed(f,'two@example.com','sign');const secondView=await open(second);
    expect(secondView.signers[0]?.signature).toEqual({method:'typed',typedName:'Different name'});
    await deliver(second,secondView);
    await refused(await submit(second,secondView,drawInput(drawing(true))),400,'invalid_request');
    const png=drawing();expect((await submit(second,secondView,drawInput(png))).status).toBe(204);
    await completed(client,request.id);
    const evidence=(await client.evidence(request.id)).filter(event=>event.type==='signed');
    expect(evidence.map(event=>event.signature)).toEqual([{method:'typed',typedName:'Different name',imageSha256:null,nameDifferenceStatement:firstView.nameDifferenceStatement},{method:'drawn',typedName:null,imageSha256:sha256(png),nameDifferenceStatement:null}]);
    const text=(await measurePdf(await client.download(request.id,'certificate'))).flatMap(page=>page.texts.map(mark=>mark.text)).join('');
    expect(text).toContain('Different name');expect(text.replace(/\s+/g,'')).toContain(firstView.nameDifferenceStatement.replace(/\s+/g,''));expect(text).toContain(sha256(png));
  }finally{await f.close();}
},45_000);
