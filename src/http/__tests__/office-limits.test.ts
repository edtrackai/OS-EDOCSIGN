import { request } from 'node:http';
import { createConnection, type Socket } from 'node:net';
import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { EsignError, type OfficeCaller, type OfficeSessionService } from '../../contract/index.js';
import { LINK_BODY_LIMITS, OFFICE_BODY_LIMITS, OFFICE_UPLOAD_LIMITS } from '../index.js';
import { stalledDownload } from './download-socket.js';
import { apiKey, fixture, id } from './fixture.js';

// What one user of the connected software can do to everybody else: nothing.
const token=(person:string)=>'ost_'+person.padEnd(43,'a');
/** Anybody named person-account has a session, until it is ended. */
function sessions() {
  const ended=new Set<string>();
  const office={
    authenticate:async(value:string)=>{
      const found=/^ost_([a-z0-9]+)-([a-z0-9]+?)a*$/.exec(value);
      if(!found||ended.has(value))return null;
      return {accountId:found[2]==='own'?'account':found[2],apiKeyId:'key',scopes:[],sessionId:value,metadata:{},expiresAt:'2030-01-01T00:00:00.000Z',
        person:{id:found[1],name:'Person',email:'person@example.com',role:'sender'}} as unknown as OfficeCaller;
    },
    start:async()=>{throw new EsignError('office_session_ended');},
  } as unknown as OfficeSessionService;
  return {office,end:(person:string)=>ended.add(token(person))};
}
interface Sender { socket:Socket; reply:string; closed:boolean }
function unfinished(port:number,person:string,method='PUT',path=`/office/requests/${id}/placement`,length=100000,localAddress='127.0.0.1',type='application/json'):Sender {
  const sender:Sender={socket:createConnection({host:'127.0.0.1',port,localAddress}),reply:'',closed:false};
  sender.socket.setEncoding('utf8');
  sender.socket.on('data',chunk=>{sender.reply+=chunk;});
  sender.socket.on('error',()=>{});
  sender.socket.once('close',()=>{sender.closed=true;});
  sender.socket.write(`${method} ${path} HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer ${token(person)}\r\nContent-Type: ${type}\r\nIdempotency-Key: ${randomUUID()}\r\nContent-Length: ${length}\r\n\r\n{`);
  return sender;
}
async function until(check:()=>boolean,ms=10000) {
  for(const end=Date.now()+ms;Date.now()<end;) {if(check())return;await new Promise(resolve=>setTimeout(resolve,25));}
  expect(check()).toBe(true);
}
function pendingUpload(baseUrl:string,path:string,bearer:string) {
  const req=request(baseUrl+path,{method:'POST',headers:{authorization:'Bearer '+bearer,'content-type':'application/pdf','transfer-encoding':'chunked','idempotency-key':randomUUID()}});
  const result={req,status:0,body:''};
  req.once('response',res=>{result.status=res.statusCode!;res.setEncoding('utf8');res.on('data',chunk=>{result.body+=chunk;});});
  req.once('error',()=>{});
  req.flushHeaders();
  return result;
}
const settle=()=>new Promise(resolve=>setTimeout(resolve,150));

it('keeps serving signers, colleagues and other software while one person holds unfinished bodies',async()=>{
  const s=sessions(),f=await fixture(undefined,undefined,{office:s.office}),port=Number(new URL(f.baseUrl).port),senders:Sender[]=[];
  const trickle=setInterval(()=>{for(const {socket} of senders)if(!socket.destroyed)socket.write(' ');},500);
  try{
    for(let i=0;i<300;i++){
      senders.push(unfinished(port,'ann-own','PUT',`/office/requests/${id}/placement`,100000,`127.0.0.${1+i%12}`));
      if(i%50===49)expect((await fetch(f.baseUrl+'/healthz')).status).toBe(200);
    }
    await until(()=>senders.filter(sender=>sender.closed).length===300-OFFICE_BODY_LIMITS.perPerson);
    for(const sender of senders.filter(sender=>sender.closed))expect(sender.reply).toMatch(/^HTTP\/1\.1 (503|429) /);
    expect((await fetch(f.baseUrl+'/healthz')).status).toBe(200);
    const save=(person:string)=>f.call(`/office/requests/${id}/placement`,{method:'PUT',headers:{authorization:'Bearer '+token(person),'content-type':'application/json'},body:JSON.stringify({revision:0,placement:{mode:'signature_page'}})});
    expect((await save('bob-own')).status).toBe(200);
    expect((await save('eve-other')).status).toBe(200);
  }finally{clearInterval(trickle);for(const {socket} of senders)socket.destroy();await f.close();}
});

it('does not hold connections for refused uploads',async()=>{
  const s=sessions(),f=await fixture(undefined,undefined,{office:s.office}),port=Number(new URL(f.baseUrl).port),senders:Sender[]=[];
  const trickle=setInterval(()=>{for(const {socket} of senders)if(!socket.destroyed)socket.write(' ');},500);
  try{
    for(let i=0;i<200;i++){
      senders.push(unfinished(port,'ann-own','POST','/office/documents?filename=a.pdf',100000,`127.0.0.${1+i%12}`,'application/pdf'));
      if(i%50===49)expect((await fetch(f.baseUrl+'/healthz')).status).toBe(200);
    }
    await until(()=>senders.filter(sender=>sender.closed).length===199);
    for(const sender of senders.filter(sender=>sender.closed))expect(sender.reply).toMatch(/^HTTP\/1\.1 503 /);
  }finally{clearInterval(trickle);for(const {socket} of senders)socket.destroy();await f.close();}
});

it('limits one company and all of them together, apart from the signing links',async()=>{
  const s=sessions(),f=await fixture(undefined,undefined,{office:s.office}),port=Number(new URL(f.baseUrl).port),senders:Sender[]=[];
  try{
    const people=(company:string,count:number)=>Array.from({length:count},(_,i)=>`p${i}-${company}`);
    for(const person of people('own',OFFICE_BODY_LIMITS.perAccount+5))senders.push(unfinished(port,person));
    await until(()=>senders.filter(sender=>sender.reply).length===5);
    expect(senders.filter(sender=>sender.reply.startsWith('HTTP/1.1 503'))).toHaveLength(5);
    for(let company=1;senders.filter(sender=>!sender.reply).length<OFFICE_BODY_LIMITS.total&&company<10;company++){
      for(const person of people('c'+company,OFFICE_BODY_LIMITS.perAccount))senders.push(unfinished(port,person));
      await settle();
    }
    const late=unfinished(port,'late-last');senders.push(late);
    await until(()=>!!late.reply);
    expect(late.reply).toMatch(/^HTTP\/1\.1 503 /);
    // A signer still gets through: the links have their own places.
    expect(OFFICE_BODY_LIMITS.total+LINK_BODY_LIMITS.total).toBeLessThan(300);
    expect((await f.call(`/link/sign/${id}/decline`,{method:'POST',headers:{authorization:'Bearer '+'a'.repeat(43),'content-type':'application/json'},body:'{'})).status).toBe(400);
    // The places are free again when the senders go.
    for(const {socket} of senders)socket.destroy();
    await settle();
    const again=unfinished(port,'late-last','PUT',`/office/requests/${id}/placement`,2);senders.push(again);again.socket.write('}');
    await until(()=>!!again.reply);
    expect(again.reply).toMatch(/^HTTP\/1\.1 400 /);
  }finally{for(const {socket} of senders)socket.destroy();await f.close();}
});

// Windows takes the whole answer out of the service's hands at once, so there is nothing to see there.
it.skipIf(process.platform==='win32')('limits answers that nobody reads, and ends them',async()=>{
  const s=sessions(),f=await fixture(undefined,undefined,{office:s.office,officeAnswerLimits:{total:4,perAccount:3,perPerson:2,ms:1500}}),sockets:Socket[]=[];
  const title='a'.repeat(20*1024*1024),peers:{port:number|undefined;socket:Socket}[]=[];
  f.server.on('connection',(socket:Socket)=>{peers.push({port:socket.remotePort,socket});});
  f.signing.listOfficeRequests.mockImplementation(async(caller:OfficeCaller)=>({data:[{title:caller.person.id==='quick'?'short':title}],nextCursor:null}));
  const calls=()=>f.signing.listOfficeRequests.mock.calls.length;
  const stall=async(person:string)=>{const before=calls();sockets.push(stalledDownload(f.baseUrl,'/office/requests',token(person)));await until(()=>calls()>before);await settle();};
  const list=(person:string)=>f.call('/office/requests',{headers:{authorization:'Bearer '+token(person)}}).then(async response=>{await response.arrayBuffer();return response.status;});
  try{
    await stall('ann-own');await stall('ann-own');
    expect([await list('ann-own'),await list('quick-own')]).toEqual([503,200]);
    await stall('bob-own');
    expect([await list('quick-own'),await list('quick-other')]).toEqual([503,200]);
    await stall('eve-other');
    expect(await list('quick-third')).toBe(503);
    expect(calls()).toBe(6);
    // Nobody read anything, so the service closes them and everybody has a place again.
    const mine=new Set(sockets.map(socket=>socket.localPort));
    await until(()=>peers.filter(peer=>mine.has(peer.port)).every(peer=>peer.socket.destroyed));
    expect([await list('quick-own'),await list('quick-third')]).toEqual([200,200]);
  }finally{for(const socket of sockets)socket.destroy();await f.close();}
});

it('gives every place back when a connection ends with requests still queued on it',async()=>{
  const s=sessions(),f=await fixture(undefined,undefined,{office:s.office,officeAnswerLimits:{total:4,perAccount:3,perPerson:2,ms:60_000}});
  f.signing.listOfficeRequests.mockImplementation(async(caller:OfficeCaller)=>({data:[{title:caller.person.id==='big'?'a'.repeat(20*1024*1024):'short'}],nextCursor:null}));
  const ask=(person:string,method:string,path:string,extra='')=>`${method} ${path} HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer ${token(person)}\r\n${extra}\r\n`;
  const file=`/office/requests/${id}/files/original`,upload='Content-Type: application/pdf\r\nIdempotency-Key: queued\r\nContent-Length: 3\r\n';
  const status=(path:string,init:RequestInit={})=>f.call(path,{...init,headers:{authorization:'Bearer '+token('ann-own'),...init.headers}}).then(async response=>{await response.arrayBuffer();return response.status;});
  const socket=stalledDownload(f.baseUrl,'/office/requests',token('big-other'));
  try{
    await until(()=>f.signing.listOfficeRequests.mock.calls.length===1);
    socket.write(ask('ann-own','GET','/office/requests').repeat(2)+ask('ann-own','GET',file).repeat(3)+ask('ann-own','POST','/office/documents?filename=a.pdf',upload)+'pdf');
    await until(()=>f.signing.uploadDocument.mock.calls.length===1&&f.signing.readFile.mock.calls.length===3);
    await settle();
    if(process.platform!=='win32')expect([await status('/office/requests'),await status(file)]).toEqual([503,503]);
    socket.destroy();
    await settle();
    const answers=await Promise.all([status('/office/requests'),status(file),status('/office/documents?filename=a.pdf',{method:'POST',headers:{'content-type':'application/pdf','idempotency-key':'after'},body:'pdf'})]);
    expect(answers).toEqual([200,200,201]);
  }finally{socket.destroy();await f.close();}
});

it('gives the office list in small pages',async()=>{
  const s=sessions(),f=await fixture(undefined,undefined,{office:s.office});
  const list=(limit:number)=>f.call('/office/requests?limit='+limit,{headers:{authorization:'Bearer '+token('ann-own')}}).then(response=>response.status);
  try{expect([await list(25),await list(26)]).toEqual([200,400]);}finally{await f.close();}
});

it('ends bodies and uploads that do not arrive in time',async()=>{
  const s=sessions(),f=await fixture(undefined,undefined,{office:s.office,officeBodyLimits:{...OFFICE_BODY_LIMITS,ms:300},officeUploadLimits:{...OFFICE_UPLOAD_LIMITS,ms:600,idleMs:250}});
  const sender=unfinished(Number(new URL(f.baseUrl).port),'ann-own'),idle=pendingUpload(f.baseUrl,'/office/documents',token('ann-own')),slow=pendingUpload(f.baseUrl,'/office/documents',token('bob-own'));
  const trickle=setInterval(()=>{if(!sender.socket.destroyed)sender.socket.write(' ');if(!slow.req.destroyed)slow.req.write(' ');},50);
  try{
    const started=Date.now();
    await until(()=>idle.status!==0,3000);
    expect(slow.status).toBe(0);
    await until(()=>slow.status!==0&&sender.closed,5000);
    expect(Date.now()-started).toBeGreaterThan(400);
    expect([idle.status,slow.status]).toEqual([400,400]);
    expect(sender.reply).toMatch(/^HTTP\/1\.1 400 /);
    expect(f.signing.uploadDocument).not.toHaveBeenCalled();
  }finally{clearInterval(trickle);sender.socket.destroy();idle.req.destroy();slow.req.destroy();await f.close();}
});

it('gives each person one upload, and always leaves a place for API keys',async()=>{
  const s=sessions(),f=await fixture(undefined,undefined,{office:s.office}),uploads:ReturnType<typeof pendingUpload>[]=[];
  const start=async(person:string)=>{const upload=pendingUpload(f.baseUrl,'/office/documents',token(person));uploads.push(upload);await settle();return upload;};
  try{
    const ann=await start('ann-own'),twice=await start('ann-own'),bob=await start('bob-own'),third=await start('cat-own');
    await until(()=>twice.status!==0&&third.status!==0);
    expect([ann.status,twice.status,bob.status,third.status]).toEqual([0,503,0,503]);
    const key=pendingUpload(f.baseUrl,'/v1/documents',apiKey);uploads.push(key);key.req.end('pdf');
    await until(()=>key.status!==0);
    expect(key.status).toBe(201);
    const others=[await start('a-c1'),await start('b-c1'),await start('a-c2'),await start('b-c2')],over=await start('a-c3');
    await until(()=>over.status!==0);
    expect([...others.map(upload=>upload.status),over.status]).toEqual([0,0,0,0,503]);
    const other=pendingUpload(f.baseUrl,'/v1/documents',apiKey);uploads.push(other);other.req.end('pdf');
    await until(()=>other.status!==0);
    expect(other.status).toBe(201);
    ann.req.end('pdf');
    await until(()=>ann.status!==0);
    expect(ann.status).toBe(201);
    const next=await start('ann-own');next.req.end('pdf');
    await until(()=>next.status!==0);
    expect(next.status).toBe(201);
  }finally{for(const {req} of uploads)req.destroy();await f.close();}
});

it('does not let somebody finish what they began before they lost access',async()=>{
  const s=sessions(),f=await fixture(undefined,undefined,{office:s.office}),port=Number(new URL(f.baseUrl).port);
  const body=JSON.stringify({documentSha256:'a'.repeat(64),placementRevision:0,confirmation:{version:'2026-12-31.v1',accepted:true}});
  const send=unfinished(port,'ann-own','POST',`/office/requests/${id}/send`,body.length),upload=pendingUpload(f.baseUrl,'/office/documents',token('ann-own'));
  try{
    upload.req.write('p');
    await settle();
    s.end('ann-own');
    send.socket.write(body.slice(1));upload.req.end('df');
    await until(()=>!!send.reply&&upload.status!==0);
    expect(send.reply).toMatch(/^HTTP\/1\.1 401 [\s\S]*office_session_ended/);
    expect(upload.status).toBe(401);
    expect(f.signing.sendOfficeRequest).not.toHaveBeenCalled();
    expect(f.signing.uploadDocument).not.toHaveBeenCalled();
    // The same body from somebody who still has a session goes through.
    const fine=await f.call(`/office/requests/${id}/send`,{method:'POST',headers:{authorization:'Bearer '+token('bob-own'),'content-type':'application/json'},body});
    expect(fine.status).toBe(200);
  }finally{send.socket.destroy();upload.req.destroy();await f.close();}
});

it('counts refused attempts per address and use per session, so nobody can lock a colleague out',async()=>{
  const s=sessions(),f=await fixture(undefined,undefined,{office:s.office});
  const list=(value:string)=>f.call('/office/requests',{headers:{authorization:'Bearer '+value}}).then(async response=>{await response.arrayBuffer();return response.status;});
  const code=()=>f.call('/office/session',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({code:'a'.repeat(43)})}).then(response=>response.status);
  try{
    expect(await list('junk')).toBe(401);
    expect(await code()).toBe(401);
    expect(f.counters.get('office-failed:127.0.0.1')).toBe(2);
    f.counters.set('office-failed:127.0.0.1',1200);
    expect(await list('junk')).toBe(429);
    expect(await code()).toBe(429);
    expect(await list(token('ann-own'))).toBe(200);
    expect(f.counters.get('office-failed:127.0.0.1')).toBe(1202);
    const own=[...f.counters.keys()].find(key=>key.startsWith('office:'))!;
    expect(own).not.toContain(token('ann-own'));
    f.counters.set(own,240);
    expect(await list(token('ann-own'))).toBe(429);
    expect(await list(token('bob-own'))).toBe(200);
  }finally{await f.close();}
});

it('reads the body of a new session within the places of its address',async()=>{
  const s=sessions(),f=await fixture(undefined,undefined,{office:s.office}),port=Number(new URL(f.baseUrl).port),senders:Sender[]=[];
  try{
    for(let i=0;i<LINK_BODY_LIMITS.perAddress+1;i++)senders.push(unfinished(port,'ann-own','POST','/office/session'));
    await until(()=>senders.some(sender=>sender.reply));
    expect(senders.filter(sender=>sender.reply.startsWith('HTTP/1.1 503'))).toHaveLength(1);
  }finally{for(const {socket} of senders)socket.destroy();await f.close();}
});
