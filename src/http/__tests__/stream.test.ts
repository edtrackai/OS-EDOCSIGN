import { request } from 'node:http';
import { expect, test } from 'vitest';
import { LIMITS } from '../../contract/index.js';
import { apiKey, fixture } from './fixture.js';

test('a chunked upload is stopped before the client finishes sending', async () => {
  const f = await fixture();
  try {
    const status = await new Promise<number | undefined>((resolve, reject) => {
      const req = request(f.baseUrl + '/v1/documents', {
        method: 'POST', headers: { authorization: 'Bearer ' + apiKey, 'content-type': 'application/pdf' },
      }, res => {
        res.resume();
        resolve(res.statusCode);
        req.destroy();
      });
      req.on('error', reject);
      req.setTimeout(5000, () => req.destroy(new Error('Upload did not stop')));
      req.write(Buffer.alloc(LIMITS.documentBytes));
      req.write(Buffer.alloc(1));
    });
    expect(status).toBe(413);
    expect(f.signing.uploadDocument).not.toHaveBeenCalled();
  } finally { await f.close(); }
});
