import { expect,it } from 'vitest';
import { startService } from '../../index.js';
import { integration,until } from '../../__tests__/integration-fixture.js';
import { databaseUrl } from '../../store/__tests__/database.js';
import { createWebhookReceiver } from '../../../examples/outside-client/webhook-receiver.mjs';
import { signFromLink } from '../../../examples/outside-client/client.mjs';
import type { EmailMessage,WebhookEvent } from '../../contract/index.js';

it.skipIf(!databaseUrl)('the local example receiver verifies real worker deliveries over HTTP',async()=>{
  const f=await integration();
  const mail:EmailMessage[]=[];
  const events:WebhookEvent[]=[];
  let receiver:ReturnType<typeof createWebhookReceiver>|undefined;
  let target:string|undefined;
  const service=await startService(f.config,{
    mailer:{async send(message){mail.push(message);}},
    webhook:{
      resolver:async()=>[{address:'93.184.216.34',family:4}],
      transport:async({headers,body})=>{
        if(!target)throw new Error('Receiver not ready');
        const response=await fetch(target,{method:'POST',headers,body:Buffer.from(body)});
        await response.text();
        return response.status;
      },
    },
  });
  try{
    const {client}=await f.account(service);
    const endpoint=await client.addWebhook('https://example.com/webhook',['request.completed','request.signer_signed']);
    receiver=createWebhookReceiver({secret:endpoint.secret,onEvent:event=>{events.push(event);}});
    await new Promise<void>(resolve=>receiver!.listen(0,'127.0.0.1',resolve));
    const address=receiver.address();
    if(!address||typeof address==='string')throw new Error('Expected TCP address');
    target='http://127.0.0.1:'+address.port+'/webhook';
    const request=await f.request(client);
    const link=await until(()=>mail.find(m=>m.to.email==='signer@example.com')?.text.match(/http:\/\/localhost:\d+\/sign\/[^\s]+/)?.[0]);
    await signFromLink(link);
    // They can arrive in any order.
    await until(()=>['request.completed','request.signer_signed'].every(type=>events.some(e=>e.type===type))||undefined);
    expect(events.every(e=>e.type!=='batch.finished'&&e.data.requestId===request.id)).toBe(true);
    expect(events.filter(e=>e.type==='request.signer_signed')).toHaveLength(1);
  }finally{
    await service.close();
    if(receiver)await new Promise<void>(resolve=>receiver!.close(()=>resolve()));
    await f.close();
  }
},30_000);
