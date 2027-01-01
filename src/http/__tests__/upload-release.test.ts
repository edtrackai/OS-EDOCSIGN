import { expect, test, vi } from 'vitest';
import { LIMITS } from '../../contract/index.js';
import { fixture } from './fixture.js';
import { expectUnavailable, finish, pendingUpload, waitForAdmissions } from './upload-fixture.js';

test('a failed upload releases its account slot', async () => {
  const f = await fixture();
  const uploads = [pendingUpload(f), pendingUpload(f)];
  try {
    await waitForAdmissions(f, 2);
    f.signing.uploadDocument.mockRejectedValueOnce(new Error('PDF processing failed'));
    const failure = pendingUpload(f);
    uploads.push(failure);
    expect((await finish(failure)).status).toBe(500);
    const replacement = pendingUpload(f);
    uploads.push(replacement);
    expect((await finish(replacement)).status).toBe(201);
  } finally {
    for (const upload of uploads) upload.req.destroy();
    await f.close();
  }
});

test('disconnect during body reading releases its slot', async () => {
  const f = await fixture();
  const uploads = [pendingUpload(f), pendingUpload(f), pendingUpload(f)];
  try {
    await waitForAdmissions(f, 3);
    uploads[0]!.req.write('partial PDF');
    const refused = pendingUpload(f);
    uploads.push(refused);
    await expectUnavailable(refused);
    uploads[0]!.req.destroy();
    await uploads[0]!.response.catch(() => {});
    // The client close can precede the server observing it.
    await vi.waitFor(async () => {
      const replacement = pendingUpload(f);
      uploads.push(replacement);
      expect((await finish(replacement)).status).toBe(201);
    });
    expect(f.signing.uploadDocument).toHaveBeenCalledTimes(1);
  } finally {
    for (const upload of uploads) upload.req.destroy();
    await f.close();
  }
});

test('a disconnected client still occupies a slot until PDF processing finishes', async () => {
  const f = await fixture();
  const uploads = [pendingUpload(f), pendingUpload(f)];
  let release!: () => void;
  let entered!: () => void;
  const slow = new Promise<void>(resolve => { release = resolve; });
  const working = new Promise<void>(resolve => { entered = resolve; });
  try {
    await waitForAdmissions(f, 2);
    f.signing.uploadDocument.mockImplementationOnce(async () => {
      entered();
      await slow;
      return { id: 'doc_' + 'a'.repeat(26) };
    });
    const processing = pendingUpload(f);
    uploads.push(processing);
    processing.req.end('pdf');
    await working;
    processing.req.destroy();
    await processing.response.catch(() => {});
    const refused = pendingUpload(f);
    uploads.push(refused);
    await expectUnavailable(refused);

    release();
    await vi.waitFor(async () => {
      const replacement = pendingUpload(f);
      uploads.push(replacement);
      expect((await finish(replacement)).status).toBe(201);
    });
  } finally {
    release();
    for (const upload of uploads) upload.req.destroy();
    await f.close();
  }
});

test('oversized and empty bodies release the upload slot before PDF processing', async () => {
  const f = await fixture();
  const uploads = [pendingUpload(f), pendingUpload(f)];
  try {
    await waitForAdmissions(f, 2);
    const oversized = pendingUpload(f);
    uploads.push(oversized);
    oversized.req.write(Buffer.alloc(LIMITS.documentBytes + 1));
    expect((await oversized.response).status).toBe(413);
    const empty = pendingUpload(f);
    uploads.push(empty);
    empty.req.end();
    expect((await empty.response).status).toBe(422);
    expect(f.signing.uploadDocument).not.toHaveBeenCalled();
    const replacement = pendingUpload(f);
    uploads.push(replacement);
    expect((await finish(replacement)).status).toBe(201);
  } finally {
    for (const upload of uploads) upload.req.destroy();
    await f.close();
  }
});
