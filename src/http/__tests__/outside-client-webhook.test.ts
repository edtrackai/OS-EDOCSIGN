import { createHmac,randomBytes } from 'node:crypto';
import { expect,it } from 'vitest';
import { verifyWebhook } from '../../../examples/outside-client/client.mjs';

it('verifies exact received UTF-8 bytes and rejects malformed timestamps',()=>{
  const key=randomBytes(32),secret='whsec_'+key.toString('base64');
  const body=Buffer.from(JSON.stringify({id:'evt_test',text:'Résumé'}));
  const timestamp=String(Math.floor(Date.now()/1000));
  const headers=(t:string)=>({'webhook-id':'delivery','webhook-timestamp':t,
    'webhook-signature':'v1,'+createHmac('sha256',key).update('delivery.'+t+'.').update(body).digest('base64')});
  expect(verifyWebhook({secret,headers:headers(timestamp),rawBody:new Uint8Array(body)})).toEqual({id:'evt_test',text:'Résumé'});
  expect(()=>verifyWebhook({secret,headers:headers('not-a-timestamp'),rawBody:body.toString()})).toThrow();
});
