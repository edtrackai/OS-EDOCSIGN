import { expect, it, vi } from 'vitest';
import { databaseUrl } from '../store/__tests__/database.js';
import { integration } from './integration-fixture.js';
import * as storeModule from '../store/index.js';
import { sha256 } from '../../examples/outside-client/client.mjs';

it.skipIf(!databaseUrl)('a failed atomic file write never publishes a document record', async () => {
  let fail = true;
  let originalId: string | undefined;
  const create = storeModule.createPostgresBlobStore;
  const spy = vi.spyOn(storeModule,'createPostgresBlobStore').mockImplementation(async config => {
    const store = await create(config);
    return {...store,async putDocumentUpload(document,files,limit,answer) {
      originalId=files[0]?.key;
      if(fail){fail=false;throw new Error('Interrupted file write');}
      return store.putDocumentUpload(document,files,limit,answer);
    }};
  });
  const f=await integration();
  try {
    const service=await f.start();
    const {client}=await f.account(service);
    await expect(client.uploadPdf(f.bytes,'test.pdf','same-upload')).rejects.toMatchObject({status:500});
    expect(originalId).toBeDefined();
    await expect(client.getDocument(originalId!)).rejects.toMatchObject({status:404,code:'not_found'});
    const interruptedId=originalId;
    const retried=await client.uploadPdf(f.bytes,'test.pdf','same-upload');
    expect(retried.id).not.toBe(interruptedId);
    expect(retried.sha256).toBe(sha256(f.bytes));
    expect(await client.getDocument(retried.id)).toEqual(retried);
  } finally {await f.close();spy.mockRestore();}
}, 20_000);
