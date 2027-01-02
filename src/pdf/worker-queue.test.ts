import { EventEmitter } from 'node:events';
import { expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import type { SealInput } from '../contract/index.js';

const state = vi.hoisted(() => ({ workers: [] as (EventEmitter & { terminate(): Promise<number> })[] }));
vi.mock('node:worker_threads', async () => {
  const { EventEmitter } = await import('node:events');
  return { Worker: class extends EventEmitter {
    constructor() { super(); state.workers.push(this); }
    async terminate() { return 0; }
  } };
});
import { createPdfEngine } from './index.js';

it('limits concurrent workers across engines and starts each deadline only on admission', async () => {
  vi.useFakeTimers();
  try {
    const first = createPdfEngine(), second = createPdfEngine();
    const original = new Uint8Array([1]);
    const input: SealInput = {presented:original,presentedSha256:createHash('sha256').update(original).digest('hex'),originalSha256:createHash('sha256').update(original).digest('hex'),title:'Example',requestId:'request',senderName:'Sender',confirmedBy:'Sender',account:{id:'account',name:'Account'},allSignedAt:'2026-01-01T00:00:00.000Z',placement:{mode:'signature_page'},signers:[],evidence:[]};
    const a = first.seal(input), b = second.seal(input), c = first.inspect(original);
    const aResult = expect(a).rejects.toMatchObject({code:'unavailable'});
    const bResult = expect(b).rejects.toMatchObject({code:'unavailable'});
    const cResult = expect(c).rejects.toMatchObject({code:'unavailable'});
    expect(state.workers).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(20000);
    expect(state.workers).toHaveLength(2);
    state.workers[0]!.emit('error', new Error('worker crashed'));
    await aResult;
    expect(state.workers).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(14999);
    expect(vi.getTimerCount()).toBe(2);
    await vi.advanceTimersByTimeAsync(1);
    await cResult;
    await vi.advanceTimersByTimeAsync(10000);
    await bResult;
  } finally { vi.useRealTimers(); }
});


it('isolates image validation, refuses after eight queued jobs, and reports worker failure', async () => {
  vi.useFakeTimers();
  try {
    state.workers.length = 0;
    const engine = createPdfEngine();
    const images = Array.from({length:9},()=>expect(engine.assertSignatureImage(new Uint8Array([1]))).rejects.toMatchObject({code:'unavailable'}));
    await expect(engine.assertSignatureImage(new Uint8Array([1]))).rejects.toMatchObject({code:'unavailable'});
    expect(state.workers).toHaveLength(1);
    const upload = expect(engine.inspect(new Uint8Array([1]))).rejects.toMatchObject({code:'unavailable'});
    expect(state.workers).toHaveLength(2);
    state.workers[1]!.emit('error',new Error('worker crashed'));
    await upload;
    state.workers[0]!.emit('error',new Error('worker crashed'));
    await images[0];
    for(let i=1;i<images.length;i++) { await vi.advanceTimersByTimeAsync(15000); await images[i]; }
  } finally { vi.useRealTimers(); }
});

it('gives up on a logo after five seconds and then works on the next one', async () => {
  vi.useFakeTimers();
  try {
    state.workers.length = 0;
    const engine = createPdfEngine(), picture = new Uint8Array([1]);
    const first = expect(engine.redrawLogo(picture)).rejects.toMatchObject({code:'unavailable'}), second = expect(engine.redrawLogo(picture)).rejects.toMatchObject({code:'unavailable'});
    await vi.advanceTimersByTimeAsync(4999);
    expect(state.workers).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    await first;
    expect(state.workers).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(5000);
    await second;
  } finally { vi.useRealTimers(); }
});

it('classifies an inspection worker failure as unavailable and preserves an explicit unreadable refusal', async () => {
  state.workers.length = 0;
  const engine = createPdfEngine();
  const memory = expect(engine.inspect(new Uint8Array([1]))).rejects.toMatchObject({code:'unavailable'});
  const file = expect(engine.inspect(new Uint8Array([1]))).rejects.toMatchObject({code:'document_unreadable'});
  state.workers[0]!.emit('error', new Error('Worker ran out of memory'));
  state.workers[1]!.emit('message', {error:'document_unreadable'});
  await Promise.all([memory,file]);
});

it('gives an actionable final answer for an isolated worker exhausting its own heap', async () => {
  state.workers.length = 0;
  const memory=vi.spyOn(process,'availableMemory').mockReturnValue(2*1024**3);
  try {
    const result=expect(createPdfEngine().inspect(new Uint8Array([1]))).rejects.toMatchObject({code:'document_unreadable',issues:[{path:'document',message:expect.stringContaining('Print')}]});
    state.workers[0]!.emit('error',Object.assign(new Error('heap limit'),{code:'ERR_WORKER_OUT_OF_MEMORY'}));
    await result;
  } finally {memory.mockRestore();}
});

it('keeps heap exhaustion retryable when another job was running', async () => {
  state.workers.length=0;
  const memory=vi.spyOn(process,'availableMemory').mockReturnValue(2*1024**3);
  try {
    const engine=createPdfEngine();
    const first=expect(engine.inspect(new Uint8Array([1]))).rejects.toMatchObject({code:'unavailable'});
    const second=expect(engine.inspect(new Uint8Array([1]))).rejects.toMatchObject({code:'unavailable'});
    state.workers[0]!.emit('error',Object.assign(new Error('heap limit'),{code:'ERR_WORKER_OUT_OF_MEMORY'}));
    state.workers[1]!.emit('error',new Error('worker crashed'));
    await Promise.all([first,second]);
  } finally {memory.mockRestore();}
});

it.each([[14_000_000,'document_unreadable','inspect'],[2_000_000,'unavailable','inspect'],[14_000_000,'document_unreadable','words'],[2_000_000,'unavailable','words']] as const)('classifies deadline with %s microseconds of worker CPU as %s for %s',async(cpu,code,work)=>{
  vi.useFakeTimers();
  state.workers.length=0;
  const memory=vi.spyOn(process,'availableMemory').mockReturnValue(2*1024**3);
  try {
    const engine=createPdfEngine(),file=new Uint8Array([1]);
    const result=expect(work==='inspect'?engine.inspect(file):engine.assertNoWordsCovered(file,'',[],[])).rejects.toMatchObject({code});
    Object.assign(state.workers[0]!,{cpuUsage:async()=>({user:cpu,system:0})});
    await vi.advanceTimersByTimeAsync(15000);
    await result;
  } finally {memory.mockRestore();vi.useRealTimers();}
});
