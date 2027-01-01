import {once} from 'node:events';
import {createServer,type Socket} from 'node:net';
import {expect,it} from 'vitest';
import {createMailer} from '../../mail/index.js';
import {databaseUrl} from '../../store/__tests__/database.js';
import {fixture} from './fixture.js';

it.skipIf(!databaseUrl)('aborting an open invitation SMTP connection preserves contact and allows retry',async()=>{
  const sockets=new Set<Socket>();
  const received:string[]=[];
  let connections=0;
  const server=createServer(socket=>{
    sockets.add(socket);
    socket.on('close',()=>sockets.delete(socket));
    socket.on('error',()=>{});
    if(++connections===1)return; // The first SMTP greeting never arrives.
    socket.write('220 example.com Ready\r\n');
    let buffer='',data:string[]|null=null;
    socket.on('data',chunk=>{
      buffer+=chunk.toString();
      for(let end;(end=buffer.indexOf('\r\n'))>=0;){
        const line=buffer.slice(0,end);buffer=buffer.slice(end+2);
        if(data!==null){
          if(line==='.'){
            received.push(data.join('\n'));data=null;socket.write('250 Accepted\r\n');
          }else data.push(line);
        }else if(line==='DATA'){data=[];socket.write('354 Send message\r\n');}
        else if(line==='QUIT')socket.end('221 Goodbye\r\n');
        else socket.write('250 OK\r\n');
      }
    });
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const port=(server.address() as {port:number}).port;
  const f=await fixture(undefined,undefined,createMailer({host:'127.0.0.1',port,from:'sender@example.com',user:undefined,pass:undefined}));
  let attempt:Promise<boolean>|undefined;
  try{
    const r=await f.create([1]);
    const [claim]=await f.db.store.system.claimJobs(1,60,['invite_signer']);
    if(claim?.job.kind!=='invite_signer')throw new Error('Expected invitation');
    const controller=new AbortController();
    const connected=once(server,'connection');
    attempt=f.service.runInviteSigner(claim.job,controller.signal).then(()=>false,()=>true);
    const [socket]=await connected as [Socket];
    const closed=once(socket,'close',{signal:AbortSignal.timeout(1000)});
    controller.abort();
    await closed;
    let timer:ReturnType<typeof setTimeout>|undefined;
    try{
      expect(await Promise.race([attempt,new Promise<null>(resolve=>{timer=setTimeout(()=>resolve(null),1000);})])).toBe(true);
    }finally{clearTimeout(timer);}
    expect(received).toHaveLength(0);
    const record=await f.db.store.forAccount(f.caller.accountId,tx=>tx.getRequest(r.id));
    expect(record?.signerSecrets[0]).toMatchObject({attemptedGeneration:1,attemptedAt:'2026-01-01T00:00:00.000Z',sentGeneration:0});
    expect((await f.service.listEvidence(f.caller,r.id)).filter(e=>e.type==='invite_failed')).toEqual([]);
    expect(await f.db.store.system.failClaim(claim.id,claim.attempt,'Cancelled',0)).toBe(true);
    const [retry]=await f.db.store.system.claimJobs(1,60,['invite_signer']);
    if(retry?.job.kind!=='invite_signer')throw new Error('Expected invitation retry');
    expect(retry.attempt).toBeGreaterThan(claim.attempt);
    await f.service.runInviteSigner(retry.job);
    expect(await f.db.store.system.completeClaim(retry.id,retry.attempt)).toBe(true);
    expect(received).toHaveLength(1);
    expect(received[0]).toContain('/sign/');
    expect((await f.service.listEvidence(f.caller,r.id)).filter(e=>e.type==='invited')).toHaveLength(1);
    expect((await f.db.store.forAccount(f.caller.accountId,tx=>tx.getRequest(r.id)))?.signerSecrets[0]?.sentGeneration).toBe(1);
  }finally{
    for(const socket of sockets)socket.destroy();
    await attempt;
    await new Promise<void>(resolve=>server.close(()=>resolve()));
    await f.db.close();
  }
});
