import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import type { ServerResponse } from 'node:http';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { expect,it,vi } from 'vitest';
import { databaseUrl } from '../../store/__tests__/database.js';
import * as storeModule from '../../store/index.js';
import { LIMITS } from '../../contract/index.js';
import { databaseDownload } from './database-download-fixture.js';

const readerScript = `
const {get}=require('node:http');
const {createHash}=require('node:crypto');
process.once('message',({url,token})=>{
  const hash=createHash('sha256');let size=0;
  get(url,{headers:{authorization:'Bearer '+token}},res=>{
    res.pause();
    res.on('data',chunk=>{hash.update(chunk);size+=chunk.length;});
    res.on('end',()=>process.send({size,hash:hash.digest('hex')}));
    process.once('message',()=>res.resume());
    process.send({status:res.statusCode});
  }).on('error',error=>{throw error;});
});`;

it.skipIf(!databaseUrl)('a slow 25 MiB download reads one bounded range at a time',async()=>{
  const create=storeModule.createPostgresBlobStore;
  let ranges=0,inFlight=0,peakRanges=0,peakQueued=0;
  let response:ServerResponse|undefined;
  let baseline=0,baselineBuffers=0,peak=0,livePeak=0;
  setFlagsFromString('--expose_gc');
  const gc=runInNewContext('gc') as (options:{type:string;execution:string})=>Promise<void>;
  async function sample(){
    // A second major collection finishes the preceding array-buffer sweep.
    await gc({type:'major',execution:'async'});
    await nextTurn();
    await gc({type:'major',execution:'async'});
    await nextTurn();
    const memory=process.memoryUsage();
    peak=Math.max(peak,memory.rss);
    livePeak=Math.max(livePeak,memory.arrayBuffers);
  }
  const spy=vi.spyOn(storeModule,'createPostgresBlobStore').mockImplementation(async config=>{
    const store=await create(config);
    return {...store,
      async get(){throw new Error('Whole-file read during download');},
      async readRange(a,k,o,l){
        expect(l).toBeLessThanOrEqual(LIMITS.downloadPieceBytes);
        if(ranges)expect(response!.writableLength).toBe(0);
        expect(o).toBe(ranges*LIMITS.downloadPieceBytes);
        ranges++;peakRanges=Math.max(peakRanges,++inFlight);
        try{
          if(ranges%8===0)await sample();
          return await store.readRange(a,k,o,l);
        }finally{inFlight--;}
      },
    };
  });
  const d=await databaseDownload();
  const child=spawn(process.execPath,['-e',readerScript],{stdio:['ignore','ignore','inherit','ipc']});
  let timer:ReturnType<typeof setInterval>|undefined;
  try{
    const r=await d.create(false);
    const path='/v1/signature-requests/'+r.id+'/files/presented';
    d.service.server.prependListener('request',(req,res)=>{
      if(req.url!==path)return;
      response=res;
      const write=res.write.bind(res);
      res.write=((...args:Parameters<typeof write>)=>{
        const result=write(...args);
        peakQueued=Math.max(peakQueued,res.writableLength);
        return result;
      }) as typeof res.write;
    });
    await sample();
    baseline=peak=process.memoryUsage().rss;
    baselineBuffers=livePeak=process.memoryUsage().arrayBuffers;
    timer=setInterval(()=>{peak=Math.max(peak,process.memoryUsage().rss);},10);
    const ready=once(child,'message');
    child.send({url:d.f.config.baseUrl+path,token:d.account.apiKey});
    expect((await ready)[0]).toEqual({status:200});
    // Observe a blocked write while the separate reader consumes no body data.
    // A write callback must finish before another range can be requested.
    let stalled=-1;
    await vi.waitFor(async()=>{
      expect(response?.writableLength).toBeGreaterThan(0);
      const count=ranges;
      await sample();
      expect(response?.writableLength).toBeGreaterThan(0);
      expect(ranges).toBe(count);
      stalled=count;
    },{timeout:10_000});
    expect(stalled).toBeLessThan(50);
    await sample();
    expect(ranges).toBe(stalled);
    expect(response?.writableLength).toBeGreaterThan(0);
    const finished=once(child,'message');
    child.send('resume');
    expect((await finished)[0]).toEqual({size:d.size,hash:d.expected});
    await sample();
    expect(ranges).toBe(50);
    expect(peakRanges).toBe(1);
    expect(peakQueued).toBeLessThanOrEqual(LIMITS.downloadPieceBytes);
    console.log('25 MiB download memory (MiB)',{
      stalledRanges:stalled,peakQueued,peakRanges,
      rssIncrease:(peak-baseline)/1048576,liveBufferIncrease:(livePeak-baselineBuffers)/1048576,
    });
    expect(livePeak-baselineBuffers).toBeLessThan(8*1024*1024);
    expect(peak-baseline).toBeLessThan(96*1024*1024);
  }finally{clearInterval(timer);child.kill();await d.f.close();spy.mockRestore();}
},30_000);
