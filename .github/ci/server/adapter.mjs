// An outside signer for the checks: it gets a finished hash and answers with a signature, like a cloud service.
import { constants, privateEncrypt } from 'node:crypto';
import { createServer } from 'node:http';

const key = Buffer.from(process.env.SEAL_KEY, 'base64').toString();
const sha256 = Buffer.from('3031300d060960864801650304020105000420', 'hex');
createServer(async (request, response) => {
  let text = '';
  for await (const chunk of request) text += chunk;
  const { algorithm, digest } = JSON.parse(text);
  if (request.headers.authorization !== 'Bearer ' + process.env.PDF_SIGNING_TOKEN || algorithm !== 'RS256') return response.writeHead(401).end();
  const signature = privateEncrypt({ key, padding: constants.RSA_PKCS1_PADDING }, Buffer.concat([sha256, Buffer.from(digest, 'base64')]));
  console.log('signed a hash');
  response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ signature: signature.toString('base64') }));
}).listen(8790, '127.0.0.1');
