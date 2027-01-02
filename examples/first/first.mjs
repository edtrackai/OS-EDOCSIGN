// The smallest software with OS-EDOCSIGN in it. It has no login, so it is for your own computer only.
import { readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { Signing } from './osedocsign.mjs';

const { SIGNING_URL = 'http://localhost:3000', SIGNING_API_KEY } = process.env;
// guide: signing
const signing = new Signing({ url: SIGNING_URL, key: SIGNING_API_KEY });
// In your software these two come from your own login, never from the browser.
const person = { id: 'user-1', name: 'Ann Example' }, customer = { id: 'customer-1', name: 'Example Ltd' };
// guide: end

// guide: work
const work = {
  '/signing-link': () => signing.link(person, customer),
  // Asks for what is signed, and saves each signed PDF beside this program.
  '/signed': async () => {
    const { data } = await signing.call('GET', '/v1/signature-requests?status=completed', { customer });
    for (const { id } of data) await writeFile(id + '.pdf', (await signing.files(id, customer)).sealed);
    return data.map(({ id, title }) => `${title}: ${id}.pdf`);
  },
};
// guide: end
const files = { '/': ['page.html', 'text/html'], '/osedocsign-frame.js': ['osedocsign-frame.js', 'text/javascript'] };

createServer(async (req, res) => {
  const say = (status, type, body) => res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' }).end(body);
  // Another website can give its own name the address of your computer, and then ask for a link here. In a real program your login stops that.
  if (!['localhost:5050', '127.0.0.1:5050'].includes(req.headers.host)) return say(403, 'text/plain', '');
  try {
    if (req.method === 'POST' && work[req.url]) return say(200, 'application/json', JSON.stringify(await work[req.url]()));
    if (req.method === 'GET' && files[req.url]) return say(200, files[req.url][1], await readFile(files[req.url][0]));
    say(404, 'text/plain', '');
  } catch (error) { console.error(error.message); say(500, 'text/plain', ''); }
}).listen(5050, '127.0.0.1', () => console.log('Open http://localhost:5050'));
