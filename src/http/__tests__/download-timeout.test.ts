import { setImmediate as nextTurn } from 'node:timers/promises';
import type { ServerResponse } from 'node:http';
import { expect, test } from 'vitest';
import { LIMITS } from '../../contract/index.js';
import { fileDownload, apiKey, fixture, id, token } from './fixture.js';
import { expectUnavailable, stalledDownload } from './download-socket.js';

const apiPath = '/v1/signature-requests/' + id + '/files/sealed';
const linkPath = '/link/place/' + id + '/document';

test('stalled readers release every slot on inactivity', async () => {
  const f = await fixture(undefined, {idleMs:2000});
  const bytes = new Uint8Array(LIMITS.documentBytes);
  const responses:ServerResponse[]=[];
  f.server.prependListener('request',(req,res)=>{
    if(req.url===apiPath||req.url===linkPath)responses.push(res);
  });

  async function admitted(count:number){
    const deadline=Date.now()+4000;
    while(responses.filter(res=>!res.destroyed&&res.writableLength>0).length<count){
      if(Date.now()>deadline)throw new Error('Readers did not reach backpressure');
      await nextTurn();
    }
  }
  f.signing.readFile.mockResolvedValue(fileDownload(bytes));
  f.signing.readPlacementDocument.mockResolvedValue(fileDownload(bytes));
  const sockets = [
    ...Array.from({length:8},()=>stalledDownload(f.baseUrl,apiPath,apiKey)),
    stalledDownload(f.baseUrl,linkPath,token),stalledDownload(f.baseUrl,linkPath,token),
  ];
  try {
    await admitted(10);
    expect(f.signing.readFile).toHaveBeenCalledTimes(8);
    expect(f.signing.readPlacementDocument).toHaveBeenCalledTimes(2);
    await expectUnavailable(await f.call(apiPath));
    await expectUnavailable(await f.call(linkPath, { headers: { authorization: 'Bearer ' + token } }));
    // Observe the server closing each socket before allowing clients to read.
    const closed=Promise.all(responses.slice(0,10).map(res=>res.destroyed?Promise.resolve():new Promise<void>(resolve=>res.once('close',resolve))));
    await closed;
    expect(responses.slice(0,10).every(res=>!res.writableFinished)).toBe(true);
    sockets.forEach(socket=>socket.destroy());
    for(let i=0;i<8;i++)sockets.push(stalledDownload(f.baseUrl,apiPath,apiKey));
    for(let i=0;i<2;i++)sockets.push(stalledDownload(f.baseUrl,linkPath,token));
    await admitted(10);
    expect(f.signing.readFile).toHaveBeenCalledTimes(16);
    expect(f.signing.readPlacementDocument).toHaveBeenCalledTimes(4);
  } finally {

    sockets.forEach(socket => socket.destroy());
    await f.close();
  }
},15000);
