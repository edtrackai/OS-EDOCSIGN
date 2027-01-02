import type { Response } from 'express';
import { EsignError, LIMITS, type FileDownload } from '../contract/index.js';

export interface DownloadTimeouts {
  idleMs: number;
  readMs?: number;
  totalMs?: number;
}

export const downloadLimits = {
  api: { perPool: 32, perAccount: 8 },
  link: { perPool: 128, perAccount: 32, perLink: 2 },
  /** Here a link is one person. */
  office: { perPool: 32, perAccount: 8, perLink: 3 },
} as const;
export const defaultDownloadTimeouts: DownloadTimeouts = { idleMs: 30_000, totalMs: 3_600_000 };

interface Pool {
  active: number;
  accounts: Map<string, number>;
}

const pools: Record<'api' | 'link' | 'office', Pool> = {
  api: { active: 0, accounts: new Map() },
  office: { active: 0, accounts: new Map() },
  link: { active: 0, accounts: new Map() },
};

const links = new Map<string, number>();

type DownloadTarget =
  | { kind: 'api'; accountId: string; filename: string }
  | { kind: 'link' | 'office'; accountId: string; linkId: string; filename?: string };

function increment(counts: Map<string, number>, key: string) {
  counts.set(key, (counts.get(key) ?? 0) + 1);
}

function decrement(counts: Map<string, number>, key: string) {
  const count = counts.get(key)! - 1;
  if (count) counts.set(key, count);
  else counts.delete(key);
}

export async function download(res: Response, target: DownloadTarget,
  timeouts: DownloadTimeouts, read: () => Promise<FileDownload>, track:<T>(work:Promise<T>)=>Promise<T> = work=>work): Promise<void> {
  if (res.destroyed) return;
  const { kind, accountId } = target;
  const pool = pools[kind];
  const limits = downloadLimits[kind];
  if (pool.active >= limits.perPool || (pool.accounts.get(accountId) ?? 0) >= limits.perAccount ||
      (target.kind !== 'api' && (links.get(target.linkId) ?? 0) >= downloadLimits[target.kind].perLink)) {
    throw new EsignError('unavailable');
  }
  pool.active++;
  increment(pool.accounts, accountId);
  if (target.kind !== 'api') increment(links, target.linkId);

  let workEnded = false;
  let responseEnded = false;
  let released = false;
  const expire = () => res.destroy();
  const deadline=setTimeout(expire,timeouts.totalMs??defaultDownloadTimeouts.totalMs!);
  function release() {
    if (released) return;
    released = true;
    clearTimeout(deadline);
    res.off('finish', endResponse);
    res.off('close', endResponse);
    res.off('timeout',expire);
    pool.active--;
    decrement(pool.accounts, accountId);
    if (target.kind !== 'api') decrement(links, target.linkId);
  }
  function endResponse() {
    res.off('finish', endResponse);
    res.off('close', endResponse);
    res.off('timeout',expire);
    responseEnded = true;
    if (workEnded) release();
  }
  res.once('finish', endResponse);
  res.once('close', endResponse);

  async function readBounded<T>(work:()=>Promise<T>):Promise<T> {
    let timer:NodeJS.Timeout|undefined;
    let closed:(()=>void)|undefined;
    try {
      return await Promise.race([
        track(work()),
        new Promise<never>((_,reject)=>{
          closed=()=>reject(new EsignError('unavailable'));
          res.once('close',closed);
          timer=setTimeout(closed,timeouts.readMs??20_000);
        }),
      ]);
    } finally {
      clearTimeout(timer);
      if(closed)res.off('close',closed);
    }
  }
  let iterator:AsyncIterator<Uint8Array>|undefined;
  let streaming=false;
  try {
    const file=await readBounded(read);
    if(res.destroyed)return;
    if(!Number.isSafeInteger(file.size)||file.size<=0)throw new EsignError('internal_error');
    function startStreaming(){
      streaming=true;
      const filename=target.filename??'presented.pdf';
      res.status(200).type(filename==='proof.json'?'application/json':'application/pdf').set({
        'Content-Disposition': target.filename ? 'attachment; filename="' + filename + '"' : 'inline; filename="presented.pdf"',
        'Content-Length': String(file.size),
      });
      res.setTimeout(timeouts.idleMs,expire);
      res.flushHeaders();
    }
    // For small files the first piece is also where delivery is recorded.
    // Keep the response uncommitted until that final authorisation succeeds.
    if(file.size>LIMITS.downloadPieceBytes)startStreaming();
    iterator=file.pieces[Symbol.asyncIterator]();
    let sent=0;
    while(!res.destroyed) {
      const next=await readBounded(()=>iterator!.next());
      if(next.done)break;
      const piece=next.value;
      if(!piece.byteLength||piece.byteLength>LIMITS.downloadPieceBytes||sent+piece.byteLength>file.size)
        throw new EsignError('internal_error');
      if(!streaming)startStreaming();
      const buffer=Buffer.from(piece.buffer,piece.byteOffset,piece.byteLength);
      await new Promise<void>((resolve,reject)=>{
        function closed(){resolve();}
        res.once('close',closed);
        res.write(buffer,error=>{
          res.off('close',closed);
          if(error&&!res.destroyed)reject(error);
          else resolve();
        });
      });
      sent+=piece.byteLength;
    }
    if(!res.destroyed){
      if(sent!==file.size)throw new EsignError('internal_error');
      res.end();
    }
  } catch(error) {
    if(streaming)res.destroy();
    else release();
    throw error;
  } finally {
    // A timed-out database read is independently bounded; do not wait on a stuck iterator.
    if(iterator?.return)void track(iterator.return()).catch(()=>{});
    workEnded=true;
    if(responseEnded)release();
    else if(res.destroyed||res.writableFinished)endResponse();
  }
}
