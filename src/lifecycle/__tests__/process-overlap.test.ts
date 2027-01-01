import {fork,type ChildProcess} from 'node:child_process';
import {createHash,createHmac} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {expect,it,vi} from 'vitest';
import pg from 'pg';
import {databaseUrl} from '../../store/__tests__/database.js';
import {fixture,collect} from './fixture.js';

type Message={type:string;id?:string;claimed?:boolean};
class Handler {
  readonly child:ChildProcess;
  readonly messages:Message[]=[];
  constructor(url:string,key:Uint8Array){
    this.child=fork(fileURLToPath(new URL('./job-child.mjs',import.meta.url)),[],{execArgv:['--experimental-transform-types'],env:{...process.env,TEST_CHILD_DATABASE:url,TEST_CHILD_LINK_KEY:Buffer.from(key).toString('hex')},stdio:['ignore','ignore','inherit','ipc']});
    this.child.on('message',m=>this.messages.push(m as Message));
  }
  async receive(type:string){
    await vi.waitFor(()=>expect(this.messages.some(m=>m.type===type),type+' '+JSON.stringify(this.messages)).toBe(true),{timeout:5000,interval:20});
    return this.messages.splice(this.messages.findIndex(m=>m.type===type),1)[0]!;
  }
  tick(kind:string,mode:string){this.child.send({kind,mode});}
  stop(){this.child.kill('SIGSTOP');}
  resume(){this.child.kill('SIGCONT');}
  release(){this.child.send({type:'release'});}
  async close(){if(this.child.exitCode!==null||this.child.signalCode!==null)return;const exited=new Promise(resolve=>this.child.once('exit',resolve));this.child.kill('SIGKILL');await exited;}
}
it.skipIf(!databaseUrl)('stopped real lifecycle handlers cannot replace a newer claim result or repeat accepted outcomes',async()=>{
  const f=await fixture();const admin=new pg.Client({connectionString:f.db.adminUrl});await admin.connect();
  const old=new Handler(f.db.serviceUrl,f.linkKey),fresh=new Handler(f.db.serviceUrl,f.linkKey);
  async function overlap(kind:string,oldMode:string,newMode:string){
    old.tick(kind,oldMode);await old.receive('held');old.stop();
    try{
      await delay(1150);
      fresh.tick(kind,newMode);expect(await fresh.receive('done')).toMatchObject({claimed:true});await fresh.receive('handler_done');
    }finally{old.resume();}
    old.release();await old.receive('done');await old.receive('handler_done');await old.receive('job_lease_lost');
  }
  try{
    await Promise.all([old.receive('ready'),fresh.receive('ready')]);
    const r=await f.create([1]);
    await overlap('invite_signer','before_mail','normal');
    expect(old.messages.filter(m=>m.type==='mail')).toHaveLength(0);
    expect(fresh.messages.filter(m=>m.type==='mail')).toHaveLength(1);
    expect((await f.service.listEvidence(f.caller,r.id)).filter(e=>e.type==='invited')).toHaveLength(1);
    const token=createHmac('sha256',f.linkKey).update(r.id+'.'+r.signers[0]!.id+'.1').digest('base64url');
    await f.sign(r.id,token);
    await overlap('finalise_request','seal','normal');
    const completed=await f.service.getRequest(f.caller,r.id);
    expect(completed.status).toBe('completed');
    const sealed=await collect(await f.service.readFile(f.caller,r.id,'sealed'));
    expect(sealed.toString()).toBe('sealed '+fresh.child.pid);
    expect(createHash('sha256').update(sealed).digest('hex')).toBe(completed.hashes.sealed);
    expect((await f.service.listEvidence(f.caller,r.id)).filter(e=>e.type==='completed')).toHaveLength(1);
    expect((await admin.query('SELECT count(*)::int AS n FROM esign.blobs WHERE starts_with(id,$1)',[r.id+'.'])).rows[0].n).toBe(2);
    await overlap('notify_outcome','accepted','normal');
    expect(old.messages.filter(m=>m.type==='mail')).toHaveLength(1);
    expect(fresh.messages.filter(m=>m.type==='mail')).toHaveLength(1);
    expect(await f.service.getRequest(f.caller,r.id)).toEqual(completed);

    const failed=await f.create([1]);await f.invite();await f.sign(failed.id,f.token(0));
    await admin.query("UPDATE esign.jobs SET tries=6 WHERE data->>'kind'='finalise_request' AND data->>'requestId'=$1",[failed.id]);
    await overlap('finalise_request','seal','fail');
    expect((await f.service.getRequest(f.caller,failed.id)).problem).toBe('completion_failed');
    expect((await f.service.listEvidence(f.caller,failed.id)).filter(e=>e.type==='completion_failed')).toHaveLength(1);
    expect((await admin.query('SELECT count(*)::int AS n FROM esign.blobs WHERE starts_with(id,$1)',[failed.id+'.'])).rows[0].n).toBe(0);
  }finally{await Promise.all([old.close(),fresh.close()]);await admin.end();await f.db.close();}
},30_000);
