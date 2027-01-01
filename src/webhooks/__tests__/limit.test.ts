import {randomBytes} from 'node:crypto';
import {afterAll,beforeAll,describe,expect,it} from 'vitest';
import {LIMITS,ID_PREFIX,type Caller} from '../../contract/index.js';
import {database,databaseUrl} from '../../store/__tests__/database.js';
import {createWebhookService} from '../index.js';

describe.skipIf(!databaseUrl)('endpoint admission',()=>{
  let db:Awaited<ReturnType<typeof database>>;
  let one:ReturnType<typeof createWebhookService>,two:typeof one;
  const caller:Caller={accountId:'a',apiKeyId:'key',scopes:['webhooks:manage']};
  const input={url:'https://example.com/hooks',events:['request.sent' as const]};
  beforeAll(async()=>{
    db=await database();
    const options={
      store:db.store,clock:{now:()=>new Date()},
      ids:{next:(kind:keyof typeof ID_PREFIX)=>ID_PREFIX[kind]+'_'+randomBytes(13).toString('hex')},
      logger:{info(){},warn(){},error(){}},encryptionKey:randomBytes(32),
      resolver:async()=>[{address:'8.8.8.8',family:4 as const}],
    };
    one=createWebhookService(options);two=createWebhookService(options);
    await Promise.all(Array.from({length:LIMITS.webhookEndpoints-1},()=>one.createEndpoint(caller,input)));
  });
  afterAll(async()=>{if(db)await db.close();});
  it('atomically enforces the endpoint limit across service instances',async()=>{
    const results=await Promise.allSettled([one.createEndpoint(caller,input),two.createEndpoint(caller,input)]);
    expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(1);
    expect(results.find(r=>r.status==='rejected')).toMatchObject({reason:{code:'webhook_endpoint_limit'}});
    await expect(one.createEndpoint(caller,input)).rejects.toMatchObject({code:'webhook_endpoint_limit'});
    expect(await one.listEndpoints(caller)).toHaveLength(LIMITS.webhookEndpoints);
    await expect(two.createEndpoint({...caller,accountId:'b'},input)).resolves.toHaveProperty('id');
  });
});
