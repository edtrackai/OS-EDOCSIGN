import { createConnection, type Socket } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { expect, it, vi } from 'vitest';
import { integration } from './integration-fixture.js';
import { emailed, open, deliver, submit } from './round-two-fixture.js';
import { databaseUrl } from '../store/__tests__/database.js';
import { HTTP_SERVER_LIMITS } from '../server.js';

async function openSlow(port:number,count:number,peers:number) {
  const sockets=new Set<Socket>();
  let connected=0;
  for(let offset=0;offset<count;offset+=40){
    await Promise.all(Array.from({length:Math.min(40,count-offset)},(_,index)=>new Promise<void>(resolve=>{
      const peer=1+(offset+index)%peers;
      const socket=createConnection({host:'127.0.0.1',port,localAddress:'127.0.0.'+peer});
      sockets.add(socket);
      socket.once('connect',()=>{
        connected++;
        socket.write('GET /healthz HTTP/1.1\r\nHost: localhost\r\nX-Incomplete: ');
        resolve();
      });
      socket.on('error',()=>resolve());
      socket.once('close',()=>{sockets.delete(socket);resolve();});
    })));
  }
  await delay(100);
  return {connected,live:()=>sockets.size,close:()=>{for(const socket of sockets)socket.destroy();}};
}

it.skipIf(!databaseUrl)('serves health, readiness and a real signer while hundreds of local slow clients hold partial headers',async()=>{
  const f=await integration();
  try{
    const service=await f.start(),{client}=await f.account(service);
    await f.request(client);
    const link=await emailed(f,'signer@example.com','sign');
    const port=f.config.port;
    const single=await openSlow(port,350,1);
    try{
      expect(single.connected).toBeGreaterThan(300);
      // Socket close notifications may arrive after the server has already evicted a peer.
      await vi.waitFor(()=>expect(single.live()).toBeLessThanOrEqual(HTTP_SERVER_LIMITS.waitingPerPeer),{timeout:2000,interval:25});
      const start=performance.now();
      expect((await fetch(f.config.baseUrl+'/healthz',{signal:AbortSignal.timeout(2000)})).status).toBe(200);
      console.log(JSON.stringify({sourceAddresses:1,attempted:350,connected:single.connected,retained:single.live(),healthMs:Math.round(performance.now()-start)}));
    }finally{single.close();}
    await delay(100);
    const many=await openSlow(port,400,8);
    try{
      expect(many.connected).toBeGreaterThan(300);
      await vi.waitFor(()=>expect(many.live()).toBeLessThanOrEqual(HTTP_SERVER_LIMITS.waitingForHeaders),{timeout:2000,interval:25});
      expect(many.live()).toBeGreaterThan(300);
      const times:Record<string,number>={};
      for(const route of ['/healthz','/readyz']){
        const start=performance.now();
        expect((await fetch(f.config.baseUrl+route,{signal:AbortSignal.timeout(2500)})).status).toBe(200);
        times[route]=Math.round(performance.now()-start);
      }
      const start=performance.now(),view=await open(link);
      await deliver(link,view);
      expect((await submit(link,view)).status).toBe(204);
      times.signer=Math.round(performance.now()-start);
      expect(times.signer).toBeLessThan(5000);
      console.log(JSON.stringify({sourceAddresses:8,attempted:400,connected:many.connected,retained:many.live(),milliseconds:times}));
    }finally{many.close();}
  }finally{await f.close();}
},45000);
