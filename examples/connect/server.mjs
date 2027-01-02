// A very small piece of software with OS-EDOCSIGN in its sidebar. It needs Node 22 and no packages.
//
//   SIGNING_URL=http://localhost:3000 SIGNING_API_KEY=esk_... node examples/connect/server.mjs
//
// Then open http://localhost:4000. The signing service must list this address in OFFICE_FRAME_ORIGINS.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

/**
 * Asks the signing service for a one-time link. Run this on your server only: the API key must never reach a browser.
 * `customer` is the company this person works in, with your own permanent id for it. Leave it out when your key
 * belongs to one single account.
 */
export async function officeLink({ signingUrl, apiKey, customer, person, role = 'sender', metadata = {} }) {
  const call = (method, path, body, headers = {}) => fetch(new URL(path, signingUrl), {
    method,
    headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  const ask = () => call('POST', '/v1/office-sessions', { person, role, metadata }, customer && { 'X-Signing-Account': customer.id });
  let response = await ask();
  if (customer && response.status === 404) {
    // The first time somebody of this customer opens the screens: make the customer's account, then ask again.
    const made = await call('PUT', '/v1/accounts/' + encodeURIComponent(customer.id), { name: customer.name });
    if (!made.ok) throw new Error('The signing service answered ' + made.status + ' when making an account');
    response = await ask();
  }
  if (!response.ok) throw new Error('The signing service answered ' + response.status);
  return response.json(); // { url, expiresAt }
}

/** `signedInUser` stands for your own login. It returns the person using your software and their company, or null. */
export function exampleSoftware({ signingUrl, apiKey, signedInUser }) {
  const files = { '/': ['index.html', 'text/html'], '/page.css': ['page.css', 'text/css'], '/page.js': ['page.js', 'text/javascript'], '/osedocsign-frame.js': ['osedocsign-frame.js', 'text/javascript'] };
  return createServer(async (req, res) => {
    const answer = (status, body, type = 'application/json') => {
      res.writeHead(status, { 'Content-Type': type + '; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
        // Your page must allow the frame, and should not let others frame it.
        // Without blob: Firefox and Safari silently refuse to save files from the frame.
        'Content-Security-Policy': `default-src 'self'; img-src 'self' data:; frame-src ${new URL(signingUrl).origin} blob:; frame-ancestors 'none'` });
      res.end(body);
    };
    try {
      const file = files[req.url];
      if (req.method === 'GET' && file) return answer(200, await readFile(new URL(file[0], import.meta.url)), file[1]);
      if (req.method === 'POST' && req.url === '/signing-link') {
        // Another website must not be able to make your user's browser ask for links.
        if (!['same-origin', undefined].includes(req.headers['sec-fetch-site'])) return answer(403, '{}');
        // Always take the person from your own login, never from what the browser sends.
        const user = await signedInUser(req);
        if (!user) return answer(401, '{}');
        return answer(200, JSON.stringify(await officeLink({ signingUrl, apiKey, ...user })));
      }
      return answer(404, '{}');
    } catch (error) {
      console.error(error.message);
      return answer(502, '{}');
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { SIGNING_URL = 'http://localhost:3000', SIGNING_API_KEY, PORT = '4000' } = process.env;
  if (!SIGNING_API_KEY) { console.error('Set SIGNING_API_KEY to a key with the scopes accounts:manage,sessions:create.'); process.exit(1); }
  const signedInUser = () => ({ customer: { id: 'customer-1', name: 'Example Ltd' }, person: { id: 'user-1', name: 'Example User', email: 'user@example.com' } });
  exampleSoftware({ signingUrl: SIGNING_URL, apiKey: SIGNING_API_KEY, signedInUser })
    .listen(Number(PORT), '127.0.0.1', () => console.log(`Open http://localhost:${PORT}`));
}
