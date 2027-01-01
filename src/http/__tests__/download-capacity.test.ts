import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { expect, test } from 'vitest';
import { EsignError, LIMITS } from '../../contract/index.js';
import { fileDownload, fixture, apiKey, secondKey, thirdKey, fourthKey, fifthKey, sameAccountKey, id, token } from './fixture.js';
import { expectUnavailable, stalledDownload } from './download-socket.js';

const apiPath = '/v1/signature-requests/' + id + '/files/original';
const signPath = (requestId = id) => '/link/sign/' + requestId + '/document';
const placePath = (requestId = id) => '/link/place/' + requestId + '/document';
const bytes = new Uint8Array(LIMITS.presentedBytes);
const held = { size:bytes.length, pieces:{ async *[Symbol.asyncIterator](){ await new Promise<void>(()=>{}); yield bytes.subarray(0,1); } } };
const linkToken = () => randomBytes(32).toString('base64url');
const requestId = (letter: string) => 'req_' + letter.repeat(26);
async function admitted(sockets:ReturnType<typeof stalledDownload>[]) {
  await Promise.all(sockets.map(async socket=>{
    if(!socket.readableLength)await once(socket,'readable');
  }));
}

test('API download slots are shared across keys and limited per account and process', async () => {
  const f = await fixture(undefined, { idleMs: 4000 });
  f.signing.readFile.mockResolvedValue(held);
  const sockets = Array.from({ length: 8 }, () => stalledDownload(f.baseUrl, apiPath, apiKey));
  try {
    await admitted(sockets);
    expect(f.signing.readFile).toHaveBeenCalledTimes(8);
    await expectUnavailable(await f.call(apiPath, { headers: { authorization: 'Bearer ' + sameAccountKey } }));
    expect(f.signing.readFile).toHaveBeenCalledTimes(8);

    f.signing.readFile.mockResolvedValueOnce(fileDownload(new Uint8Array([1, 2, 3])));
    const other = await f.call(apiPath, { headers: { authorization: 'Bearer ' + secondKey } });
    expect(other.status).toBe(200);
    expect((await other.arrayBuffer()).byteLength).toBe(3);

    for (const key of [secondKey,thirdKey,fourthKey]) for(let n=0;n<8;n++) sockets.push(stalledDownload(f.baseUrl, apiPath, key));
    await admitted(sockets);
    expect(f.signing.readFile).toHaveBeenCalledTimes(33);
    await expectUnavailable(await f.call(apiPath, { headers: { authorization: 'Bearer ' + fifthKey } }));
    expect(f.signing.readFile).toHaveBeenCalledTimes(33);
    const link = await f.call(signPath(), { headers: { authorization: 'Bearer ' + token } });
    expect(link.status).toBe(200);
    await link.arrayBuffer();
  } finally {
    sockets.forEach(socket => socket.destroy());
    await f.close();
  }
});

test('link download capacity is shared per link and per account, with an independent process pool', async () => {
  const f=await fixture(undefined,{idleMs:4000});
  f.signing.readSigningDocument.mockResolvedValue(held);
  f.signing.readPlacementDocument.mockResolvedValue(held);
  const sockets=[stalledDownload(f.baseUrl,signPath(),token),stalledDownload(f.baseUrl,placePath(),token)];
  try {
    await admitted(sockets);
    expect(f.signing.readSigningDocument).toHaveBeenCalledTimes(1);
    expect(f.signing.readPlacementDocument).toHaveBeenCalledTimes(1);
    await expectUnavailable(await f.call(signPath(),{headers:{authorization:'Bearer '+token}}));
    for(let n=0;n<15;n++){
      const request='req_'+n.toString(36).padStart(26,'0');
      f.requestAccounts.set(request,'account');
      const key=linkToken();
      sockets.push(stalledDownload(f.baseUrl,signPath(request),key),stalledDownload(f.baseUrl,placePath(request),key));
    }
    await admitted(sockets);
    expect(f.signing.readSigningDocument).toHaveBeenCalledTimes(16);
    expect(f.signing.readPlacementDocument).toHaveBeenCalledTimes(16);
    await expectUnavailable(await f.call(signPath(),{headers:{authorization:'Bearer '+linkToken()}}));
    const otherRequest=requestId('e');
    f.requestAccounts.set(otherRequest,'second-account');
    f.signing.readPlacementDocument.mockResolvedValueOnce(fileDownload(new Uint8Array([1,2,3])));
    const allowed=await f.call(placePath(otherRequest),{headers:{authorization:'Bearer '+linkToken()}});
    expect(allowed.status).toBe(200);
    await allowed.arrayBuffer();
    const api=await f.call(apiPath);
    expect(api.status).toBe(200);
    await api.arrayBuffer();
  }finally{
    sockets.forEach(socket=>socket.destroy());
    await f.close();
  }
});

test('missing requests and invalid link tokens do not occupy download places', async () => {
  const f = await fixture(undefined, { idleMs: 4000 });
  const sockets = Array.from({ length: 31 }, () => stalledDownload(f.baseUrl, signPath(), linkToken()));
  f.signing.readSigningDocument.mockResolvedValue(held);
  try {
    await admitted(sockets);
    expect(f.signing.readSigningDocument).toHaveBeenCalledTimes(31);
    const missing = await f.call(signPath(requestId('z')), { headers: { authorization: 'Bearer ' + token } });
    expect(missing.status).toBe(404);
    expect((await missing.json()).error.code).toBe('link_invalid');
    expect(f.signing.readSigningDocument).toHaveBeenCalledTimes(31);

    for (let i = 0; i < 3; i++) {
      f.signing.readSigningDocument.mockRejectedValueOnce(new EsignError('link_invalid'));
      const invalid = await f.call(signPath(), { headers: { authorization: 'Bearer ' + token } });
      expect(invalid.status).toBe(404);
      expect((await invalid.json()).error.code).toBe('link_invalid');
    }
    f.signing.readSigningDocument.mockResolvedValueOnce(fileDownload(new Uint8Array([1, 2, 3])));
    const valid = await f.call(signPath(), { headers: { authorization: 'Bearer ' + linkToken() } });
    expect(valid.status).toBe(200);
    await valid.arrayBuffer();
  } finally {
    sockets.forEach(socket => socket.destroy());
    await f.close();
  }
});
