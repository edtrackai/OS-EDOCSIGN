import {expect,it} from 'vitest';
import {setTimeout as delay} from 'node:timers/promises';
import {fixture} from './fake.js';

it('seed 1109: slow, invalid and silent receivers leave a stable delivery ID for retry',async()=>{
  let mode:'slow'|'invalid'|'never'='invalid';
  const ids:string[]=[];
  const f=fixture(undefined,async ({headers})=>{
    ids.push(headers['webhook-id']!);
    if(mode==='invalid')return 0;
    if(mode==='never')return new Promise<number>(()=>{});
    await delay(50);return 204;
  });
  await f.create();
  await f.fanOut();
  const delivery=f.delivery();
  await expect(f.service.runDelivery(delivery)).rejects.toMatchObject({code:'unavailable'});
  mode='never';
  await expect(f.service.runDelivery(delivery)).rejects.toMatchObject({code:'unavailable'});
  mode='slow';
  await f.service.runDelivery(delivery);
  expect(ids).toHaveLength(3);
  expect(new Set(ids).size).toBe(1);
},20000);
