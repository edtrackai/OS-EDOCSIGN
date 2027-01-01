import { expect, test } from 'vitest';
import { apiKey, fixture, fourthKey, sameAccountKey, secondKey, thirdKey } from './fixture.js';
import { expectUnavailable, finish, pendingUpload, waitForAdmissions } from './upload-fixture.js';

test('three uploads per account, across different API keys, before reading any body', async () => {
  const f = await fixture();
  const uploads = [pendingUpload(f), pendingUpload(f), pendingUpload(f)];
  try {
    await waitForAdmissions(f, 3);
    const refused = pendingUpload(f, sameAccountKey);
    uploads.push(refused);
    await expectUnavailable(refused);
    expect(f.signing.uploadDocument).not.toHaveBeenCalled();

    const other = pendingUpload(f, secondKey);
    uploads.push(other);
    expect((await finish(other)).status).toBe(201);
    expect((await finish(uploads[0]!)).status).toBe(201);
    const replacement = pendingUpload(f, sameAccountKey);
    uploads.push(replacement);
    expect((await finish(replacement)).status).toBe(201);
  } finally {
    for (const upload of uploads) upload.req.destroy();
    await f.close();
  }
});

test('eight uploads per process, across accounts and app instances', async () => {
  const f = await fixture();
  const otherApp = await fixture();
  const keys = [apiKey, apiKey, apiKey, secondKey, secondKey, secondKey, thirdKey, thirdKey];
  const uploads = keys.map(key => pendingUpload(f, key));
  try {
    await waitForAdmissions(f, 8);
    const refused = pendingUpload(otherApp, fourthKey);
    uploads.push(refused);
    await expectUnavailable(refused);
    expect(f.signing.uploadDocument).not.toHaveBeenCalled();
    expect(otherApp.signing.uploadDocument).not.toHaveBeenCalled();

    expect((await finish(uploads[0]!)).status).toBe(201);
    const replacement = pendingUpload(otherApp, fourthKey);
    uploads.push(replacement);
    expect((await finish(replacement)).status).toBe(201);
  } finally {
    for (const upload of uploads) upload.req.destroy();
    await Promise.all([f.close(), otherApp.close()]);
  }
});
