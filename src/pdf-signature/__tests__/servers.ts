import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Identity } from './certificates.js';
import { withFiles } from './judge.js';

export type Answer = (request: IncomingMessage, body: Buffer, response: ServerResponse) => unknown;

/** A server on this computer that answers as a test says. */
export async function serveOnce(answer: Answer) {
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', chunk => chunks.push(chunk)).on('end', () => void answer(request, Buffer.concat(chunks), response));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`,
    close: () => new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); }),
  };
}

const CONFIG = `[tsa]
default_tsa = here
[here]
serial = ./serial
default_policy = 1.2.3.4.1
digests = sha256
accuracy = secs:1
ordering = yes
ess_cert_id_chain = no
ess_cert_id_alg = sha256
`;

/** A real timestamp answer, made by OpenSSL and not by the code under test. */
export function opensslTimestamp(question: Buffer, server: Identity, digest = 'sha256'): Promise<Buffer> {
  return withFiles({ config: CONFIG, question, certificate: server.certificate.toString(), key: server.key.export({ type: 'pkcs8', format: 'pem' }) as string, serial: '01' }, async (path, openssl) => {
    const { readFile, writeFile } = await import('node:fs/promises');
    await writeFile(path('config'), CONFIG.replace('./serial', path('serial').replaceAll('\\', '/')));
    await openssl('ts', '-reply', '-config', path('config'), '-queryfile', path('question'), '-signer', path('certificate'), '-inkey', path('key'), `-${digest}`, '-out', path('answer'));
    return readFile(path('answer'));
  });
}
