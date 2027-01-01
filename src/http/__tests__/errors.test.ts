import { expect, test } from 'vitest';
import { fixture } from './fixture.js';

test('unexpected errors carry safe correlation fields and the original error for the logger', async () => {
  const f = await fixture();
  try {
    const secret = crypto.randomUUID();
    const error = new Error(secret);
    f.signing.getDocument.mockRejectedValueOnce(error);
    const response = await f.call('/v1/documents/doc_' + 'a'.repeat(26));
    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain(secret);
    expect(f.logger.error).toHaveBeenCalledTimes(1);
    const [message, fields] = f.logger.error.mock.calls[0]!;
    expect(fields.error).toBe(error);
    const { error: loggedError, ...metadata } = fields;
    expect(loggedError.message).toContain(secret);
    expect(message).toBe('unexpected_http_error');
    expect(metadata).toEqual({
      httpRequestId: response.headers.get('x-request-id'),
      route: '/v1/documents/:documentId', method: 'GET',
    });
    expect(JSON.stringify([message, metadata])).not.toContain(secret);
  } finally { await f.close(); }
});
