import { expect, test } from 'vitest';
import { LIMITS, SIGNER_CONSENT_VERSION } from '../../contract/index.js';
import { fixture, id, token } from './fixture.js';

test('the JSON limit accepts a drawn signature near the contract maximum', async () => {
  const f = await fixture();
  try {
    const prefix = 'data:image/png;base64,';
    const response = await f.call('/link/sign/' + id, {
      method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({
        signature: { method: 'drawn', imagePng: prefix + 'A'.repeat(LIMITS.signatureImageChars - prefix.length) },
        consent: { version: SIGNER_CONSENT_VERSION, accepted: true },
        documentSha256: 'a'.repeat(64),printedDate:'2026-01-01 UTC',
      }),
    });
    expect(response.status).toBe(204);
    expect(f.signing.submitSignature).toHaveBeenCalledTimes(1);
  } finally { await f.close(); }
});
