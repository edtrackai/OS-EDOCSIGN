import { createConnection, type Socket } from 'node:net';
import { expect, it } from 'vitest';
import { LINK_BODY_LIMITS } from '../index.js';
import { fixture, token } from './fixture.js';

const requestId=(i:number)=>'req_'+String(i).padStart(26,'0');
const head=(path:string,type='application/json')=>`POST ${path} HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer ${token}\r\nContent-Type: ${type}\r\nContent-Length: 100000\r\n\r\n{`;
interface Sender { socket:Socket; reply:string; closed:boolean }
function send(port:number,text:string,localAddress:string):Sender {
  const sender:Sender={socket:createConnection({host:'127.0.0.1',port,localAddress}),reply:'',closed:false};
  sender.socket.setEncoding('utf8');
  sender.socket.on('data',chunk=>{sender.reply+=chunk;});
  sender.socket.on('error',()=>{});
  sender.socket.once('close',()=>{sender.closed=true;});
  sender.socket.write(text);
  return sender;
}
async function until(check:()=>boolean,ms=10000) {
  for(const end=Date.now()+ms;Date.now()<end;) {if(check())return;await new Promise(resolve=>setTimeout(resolve,25));}
  expect(check()).toBe(true);
}

it('keeps answering while many senders hold unfinished bodies on public links',async()=>{
  const f=await fixture(undefined,undefined,{}),port=Number(new URL(f.baseUrl).port),senders:Sender[]=[];
  const trickle=setInterval(()=>{for(const {socket} of senders)if(!socket.destroyed)socket.write(' ');},500);
  try{
    for(let i=0;i<300;i++) {
      senders.push(send(port,head(`/link/sign/${requestId(i)}`),`127.0.0.${1+i%12}`));
      if(i%50===49)expect((await fetch(f.baseUrl+'/healthz')).status).toBe(200);
    }
    // Every refused sender has its answer and, soon after, no connection.
    await until(()=>senders.filter(sender=>sender.closed).length===300-LINK_BODY_LIMITS.total);
    for(const sender of senders.filter(sender=>sender.closed))expect(sender.reply).toMatch(/^HTTP\/1\.1 (503|429) /);
    expect(senders.filter(sender=>!sender.closed&&sender.reply)).toHaveLength(0);
    expect((await fetch(f.baseUrl+'/healthz')).status).toBe(200);
  }finally{clearInterval(trickle);for(const {socket} of senders)socket.destroy();await f.close();}
});

it('limits one address and frees its places again',async()=>{
  const f=await fixture(undefined,undefined,{}),port=Number(new URL(f.baseUrl).port),senders:Sender[]=[];
  try{
    for(let i=0;i<LINK_BODY_LIMITS.perAddress+1;i++)senders.push(send(port,head(`/link/sign/${requestId(i)}`),'127.0.0.2'));
    await until(()=>senders.some(sender=>sender.reply));
    expect(senders.filter(sender=>sender.reply.startsWith('HTTP/1.1 503'))).toHaveLength(1);
    const other=send(port,head(`/link/sign/${requestId(90)}`).replace('100000','2')+'}','127.0.0.3');senders.push(other);
    await until(()=>!!other.reply);
    expect(other.reply).not.toMatch(/^HTTP\/1\.1 503/);
    for(const {socket} of senders)socket.destroy();
    await until(()=>senders.every(sender=>sender.closed));
    await new Promise(resolve=>setTimeout(resolve,100));
    const again=send(port,head(`/link/sign/${requestId(91)}`).replace('100000','2')+'}','127.0.0.2');senders.push(again);
    await until(()=>!!again.reply);
    expect(again.reply).not.toMatch(/^HTTP\/1\.1 503/);
  }finally{for(const {socket} of senders)socket.destroy();await f.close();}
});

it('ends a body that does not arrive in time',async()=>{
  const f=await fixture(undefined,undefined,{linkBodyLimits:{...LINK_BODY_LIMITS,ms:300}}),port=Number(new URL(f.baseUrl).port);
  const sender=send(port,head(`/link/sign/${requestId(1)}`),'127.0.0.1'),trickle=setInterval(()=>{if(!sender.socket.destroyed)sender.socket.write(' ');},50);
  try{await until(()=>sender.closed,5000);expect(sender.reply).toMatch(/^HTTP\/1\.1 400 /);}
  finally{clearInterval(trickle);sender.socket.destroy();await f.close();}
});

it('lets a steady sender finish a refused upload and read the answer afterwards',async()=>{
  const f=await fixture(undefined,undefined,{}),size=1_500_000,piece='x'.repeat(50_000);
  const sender=send(Number(new URL(f.baseUrl).port),head('/v1/documents?filename=a.pdf','application/pdf').replace('100000',String(size)).slice(0,-1),'127.0.0.1');
  try{
    // Read nothing until the whole document has been sent, over about 3 seconds.
    sender.socket.pause();
    for(let sent=0;sent<size;sent+=piece.length) {
      expect(sender.closed).toBe(false);
      sender.socket.write(piece);await new Promise(resolve=>setTimeout(resolve,100));
    }
    sender.socket.resume();
    await until(()=>/\r\n\r\n.*"code"/s.test(sender.reply),5000);
    expect(sender.reply).toMatch(/^HTTP\/1\.1 401 /);
    expect(sender.closed).toBe(false);
  }finally{sender.socket.destroy();await f.close();}
});

it.each([['an unknown path','/nothing'],['a refused key','/v1/requests']])('does not wait for the rest of a body sent to %s',async(_,path)=>{
  const f=await fixture(undefined,undefined,{}),sender=send(Number(new URL(f.baseUrl).port),head(path),'127.0.0.1');
  const trickle=setInterval(()=>{if(!sender.socket.destroyed)sender.socket.write(' ');},100);
  try{await until(()=>sender.closed,5000);expect(sender.reply).toMatch(/^HTTP\/1\.1 40[14] /);}
  finally{clearInterval(trickle);sender.socket.destroy();await f.close();}
});
