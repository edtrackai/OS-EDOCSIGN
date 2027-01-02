// The small program between OS-EDOCSIGN and a key that nobody can copy, here in Google Cloud KMS. For another provider,
// only `askGoogle` changes. Run it next to the service, on a Google machine whose account may sign with the key:
//   PDF_SIGNING_TOKEN=… KMS_KEY_VERSION=projects/…/cryptoKeyVersions/1 node google-kms.mjs
import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';

const HASHES = { RS256: 'sha256', ES256: 'sha256', ES384: 'sha384' };
const METADATA = 'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token';
const secret = value => createHash('sha256').update(value).digest();

async function askGoogle(keyVersion, hash, digest, call) {
  const signal = AbortSignal.timeout(12_000);
  const account = await call(METADATA, { headers: { 'metadata-flavor': 'Google' }, signal });
  if (!account.ok) throw new Error('No Google account');
  const { access_token: accessToken } = await account.json();
  const answer = await call(`https://cloudkms.googleapis.com/v1/${keyVersion}:asymmetricSign`, {
    method: 'POST', signal, headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' }, body: JSON.stringify({ digest: { [hash]: digest } }),
  });
  if (!answer.ok) throw new Error(`Google answered ${answer.status}`);
  return (await answer.json()).signature;
}

/** Answers `{algorithm, digest}` with `{signature}`, and only to the service that knows the token. */
export function createAdapter({ token, keyVersion, call = fetch }) {
  return createServer(async (request, response) => {
    const answer = (status, body) => response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    try {
      if (!timingSafeEqual(secret(request.headers.authorization ?? ''), secret(`Bearer ${token}`))) return answer(401, {});
      let text = '';
      for await (const chunk of request) if ((text += chunk).length > 1000) return answer(413, {});
      const { algorithm, digest } = JSON.parse(text), hash = Object.hasOwn(HASHES, algorithm) ? HASHES[algorithm] : undefined;
      if (!hash || Buffer.from(digest, 'base64').length !== (hash === 'sha384' ? 48 : 32)) return answer(400, {});
      answer(200, { signature: await askGoogle(keyVersion, hash, digest, call) });
    } catch (error) {
      console.error(error instanceof SyntaxError ? 'The question was not JSON' : error.message);
      if (!response.headersSent) answer(error instanceof SyntaxError ? 400 : 502, {});
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { PDF_SIGNING_TOKEN: token, KMS_KEY_VERSION: keyVersion } = process.env;
  if (!token || token.length < 16 || !keyVersion) throw new Error('Set PDF_SIGNING_TOKEN and KMS_KEY_VERSION');
  createAdapter({ token, keyVersion }).listen(8790, '127.0.0.1', () => console.log('Set PDF_SIGNING_URL=http://127.0.0.1:8790/'));
}
