// A very small piece of software with OS-EDOCSIGN in its sidebar. It needs Node 22 and no packages.
//
//   SIGNING_URL=http://localhost:3000 SIGNING_API_KEY=esk_... node examples/connect/server.mjs
//
// Then open the address that it prints. PORT is 4000 when you leave it out. The signing service must list this address in OFFICE_FRAME_ORIGINS.
// Webhooks only reach a public https address. If this program has one, set it as PUBLIC_URL. Signed PDFs then go into the folder SIGNED_FOLDER,
// which only this program should be able to use. Without it, that is .osedocsign-example in your home folder.
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, statSync } from 'node:fs';
import { readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { Signing, SigningError, readWebhook } from '../../connect/node/osedocsign.mjs';

const TOO_LARGE = new Error('More than 1 MB arrived');

/** Stands for your own database. What is missing here is asked for on the screen. */
export const exampleRecord = () => ({ id: 'flat-4', address: '4 Main Street, Example Town', firstDay: '2027-02-01', rent: '950.00',
  tenant: { name: 'Terry Tenant', email: 'terry@example.com' }, reportId: null });

/** "Send for signing" on a record, with a template that is filled in from the record. */
async function leaseLink(signing, { person, customer, role }, record) {
  const link = () => signing.link(person, customer, { role, confirmEveryMinutes: 15, metadata: { record: record.id, document: 'lease' }, start: {
    template: { reference: 'lease' },
    people: [{ role: 'tenant', name: record.tenant.name, email: record.tenant.email }],
    values: { address: record.address, first_day: record.firstDay, rent: record.rent },
  } });
  try { return await link(); }
  catch (error) { if (error.code !== 'not_found') throw error; }
  // This customer has no such template yet. Managers can also make or change it in the screens.
  const pdf = simplePdf(['Lease agreement', '', 'Address', '', 'First day', '', 'Rent each month']);
  const { id: documentId } = await signing.uploadDocument(pdf, customer, 'lease.pdf');
  const blank = (key, label, kind, y, more) => ({ key, label, kind, boxes: [{ page: 1, x: 200, y, width: 300, height: 20 }], ...more });
  try {
    await signing.call('POST', '/v1/templates', { customer, idempotencyKey: randomUUID(), body: {
      reference: 'lease', name: 'Lease', documentId, title: 'Lease agreement', message: 'Please read and sign your lease.',
      roles: [{ key: 'tenant', label: 'Tenant', order: 1 }], placement: signatureOf('tenant'),
      blanks: [blank('address', 'Address', 'text', 106), blank('first_day', 'First day', 'date', 154), blank('rent', 'Rent each month', 'money', 202, { symbol: '£' })] } });
  } catch (error) { if (error.code !== 'template_reference_used') throw error; } // somebody else was faster
  return link();
}

/** "Send for signing" on a record, with a PDF that your software makes itself. */
async function reportLink(signing, { person, customer, role }, record) {
  if (!record.reportId) {
    const pdf = simplePdf(['Handover report', '', record.address, '', 'The flat was handed over with two keys.']);
    // Keep the id with your record. A PDF that is made again is another document, and pressing the button again would then make a second draft.
    const { id } = await signing.uploadDocument(pdf, customer, 'handover-report.pdf');
    record.reportId = id;
  }
  const { name, email } = record.tenant;
  return signing.link(person, customer, { role, confirmEveryMinutes: 15, metadata: { record: record.id, document: 'report' }, start: {
    documentId: record.reportId, title: 'Handover report',
    // Without a complete name and address, leave the people out: the screen asks for them.
    ...(name && email ? { signers: [{ key: 'tenant', name, email, order: 1 }], placement: signatureOf('tenant') } : {}),
  } });
}
const signatureOf = signer => ({ mode: 'fields', fields: [{ signer, type: 'signature', page: 1, x: 60, y: 600, width: 220, height: 50 }] });

/** One page with a few lines of plain text. Your software has its own way to make PDFs. */
function simplePdf(lines) {
  const text = lines.map(line => `(${line.replace(/[^ -~]/g, '?').replace(/[\\()]/g, '\\$&')}) Tj T*`).join(' ');
  const drawing = `BT /F1 12 Tf 24 TL 60 772 Td ${text} ET`;
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${drawing.length} >>\nstream\n${drawing}\nendstream`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  let file = '%PDF-1.7\n';
  const starts = objects.map((object, index) => { const at = file.length; file += `${index + 1} 0 obj\n${object}\nendobj\n`; return at; });
  const table = file.length;
  file += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n` + starts.map(at => String(at).padStart(10, '0') + ' 00000 n \n').join('') +
    `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${table}\n%%EOF\n`;
  return Buffer.from(file, 'latin1');
}

/** `signedInUser` stands for your own login. It returns the person using your software and their company, or null. */
export function exampleSoftware({ signingUrl, apiKey, signedInUser, record = exampleRecord(), publicUrl, startKey, signedFolder }) {
  // guide: signing
  const secrets = new Map(); // Stands for your own database: a list for each customer.
  const webhook = publicUrl && {
    url: publicUrl + '/signing-webhook/{customer}',
    secrets: customerId => secrets.get(customerId) ?? [],
    save: (customerId, secret) => secrets.set(customerId, [...secrets.get(customerId) ?? [], secret]),
  };
  const signing = new Signing({ url: signingUrl, key: apiKey, webhook });
  // guide: end

  // What each button opens. With `confirmEveryMinutes`, the screens end by themselves unless `keepOpen` is called within that time.
  const links = {
    '/signing-link': ({ person, customer, ...more }) => signing.link(person, customer, { confirmEveryMinutes: 15, ...more }),
    '/records/flat-4/lease': user => leaseLink(signing, user, record),
    '/records/flat-4/report': user => reportLink(signing, user, record),
  };

  /** Says that this person may still use the screens, in the role they have now. */
  function keepOpen({ person, customer, role = 'sender' }) {
    // guide: open
    return signing.call('POST', '/v1/office-sessions/confirm', { customer, body: { personId: person.id, role } });
    // guide: end
  }

  /** Strangers can call this address too, so it does not read everything. */
  async function readBody(req) {
    const parts = [];
    let size = 0;
    for await (const part of req.iterator({ destroyOnReturn: false })) {
      size += part.length;
      if (size > 1_000_000) throw TOO_LARGE;
      parts.push(part);
    }
    return Buffer.concat(parts);
  }

  /** Stands for a table in your database: one small file for each event, with the id of the event as its name. */
  async function saveEvent(event, customerId) {
    const name = join(signedFolder, event.id), stored = () => ['.json', '.done', '.failed'].some(end => existsSync(name + end));
    if (stored()) return; // the same event can come twice, also at the same moment
    const { requestId, metadata } = event.data;
    await writeWhole(name + '.json', { customerId, requestId, record: metadata.record, savedAt: Date.now() / 1000, tries: 0, nextTry: 0 })
      .catch(error => { if (!stored()) throw error; });
  }

  /** So that nobody reads half a file. */
  async function writeWhole(path, value) {
    const half = `${path}.${randomUUID()}.new`;
    await writeFile(half, JSON.stringify(value));
    await rename(half, path);
  }

  async function hearWebhook(req, customerId) {
    // guide: webhook
    const event = readWebhook(req.headers, await readBody(req), secrets.get(customerId) ?? []);
    if (event.type === 'request.completed') await saveEvent(event, customerId); // in your database, by event.id
    // guide: end
  }

  /** Your own work, for every event that is saved and not done. After each failure it waits twice as long, and after three days it gives up. */
  async function fetchSigned() {
    for (const file of (await readdir(signedFolder)).filter(file => /^evt_\w+\.json$/.test(file))) try {
      const path = join(signedFolder, file), event = JSON.parse(await readFile(path, 'utf8')), now = Date.now() / 1000;
      const { customerId, requestId, record } = event, wait = Math.min(10 * 2 ** event.tries, 3600);
      if (now < event.nextTry && event.nextTry <= now + 3600) continue; // further away only when the clock of this computer was wrong
      await writeWhole(path, { ...event, tries: event.tries + 1, nextTry: now + wait });
      try {
        // guide: fetch
        const { sealed } = await signing.files(requestId, { id: customerId });
        // guide: end
        await writeFile(join(signedFolder, requestId + '.pdf'), sealed);
        await rename(path, path.replace('.json', '.done'));
        console.log(`Signed: ${record}, ${sealed.length} bytes, ${requestId}.pdf in ${signedFolder}`);
      } catch (error) {
        // Only after a try: this program may have been off for days.
        if (now - event.savedAt > 3 * 24 * 3600) {
          await rename(path, path.replace('.json', '.failed'));
          console.error(`GIVEN UP after three days: ${requestId} of ${customerId}. Look at ${file.replace('.json', '.failed')} in ${signedFolder}: ${error.message}`);
        } else console.error(`${requestId} is tried again in ${wait} seconds: ${error.message}`);
      }
    } catch (error) { console.error(`${file}: ${error.message}`); }
  }
  // In your software: a job queue, or a job that runs every minute.
  if (publicUrl) void (async () => {
    for (;;) {
      await fetchSigned().catch(error => console.error(error.message));
      await pause(5000, null, { ref: false });
    }
  })();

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
      if (startKey && req.url === '/?key=' + startKey) return res.writeHead(303, { Location: '/', 'Set-Cookie': `example_key=${startKey}; HttpOnly; SameSite=Strict` }).end();
      if (req.url === '/' && !await signedInUser(req)) return answer(401, 'Open the address that this program printed in the terminal.', 'text/plain');
      const file = files[req.url];
      if (req.method === 'GET' && file) return answer(200, await readFile(new URL(file[0], import.meta.url)), file[1]);
      if (req.method === 'POST' && (req.url === '/signing-open' || Object.hasOwn(links, req.url))) {
        // Another website must not be able to make your user's browser ask for links.
        if (!['same-origin', undefined].includes(req.headers['sec-fetch-site'])) return answer(403, '{}');
        // Always take the person from your own login, never from what the browser sends.
        const user = await signedInUser(req);
        if (!user) return answer(401, '{}');
        // The open page asks this every few minutes. Somebody who lost access got the 401 above, and the screens end.
        if (req.url === '/signing-open') return answer(200, JSON.stringify(await keepOpen(user)));
        // Your software also checks here that this person may use this record.
        return answer(200, JSON.stringify(await links[req.url](user)));
      }
      const customerId = /^\/signing-webhook\/([\w.%-]+)$/.exec(req.url)?.[1];
      if (req.method === 'POST' && customerId) { await hearWebhook(req, decodeURIComponent(customerId)); return answer(204); }
      return answer(404, '{}');
    } catch (error) {
      console.error(error.message);
      if (error === TOO_LARGE) { res.setHeader('Connection', 'close'); return answer(413, '{}'); }
      // Only an answer like 204 tells the service that an event was saved. After 500 it comes again.
      return answer(!(error instanceof SigningError) ? 500 : error.code.startsWith('webhook_') ? 400 : 502, '{}');
    }
  });
}

/** A folder that only you can use. In the folder for temporary files, other users of this computer could read the PDFs or add events. */
function privateFolder() {
  const folder = join(homedir(), '.osedocsign-example');
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const { uid, mode } = statSync(folder);
  // Windows has no getuid. There, the home folder is private already.
  if (process.getuid && (uid !== process.getuid() || mode & 0o022)) {
    console.error(`Other users of this computer can change the folder ${folder}. Remove it, or name another one in SIGNED_FOLDER.`);
    process.exit(1);
  }
  return folder;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { SIGNING_URL = 'http://localhost:3000', SIGNING_API_KEY, PUBLIC_URL, SIGNED_FOLDER, PORT = '4000' } = process.env;
  if (!SIGNING_API_KEY) { console.error('Set SIGNING_API_KEY to a key with the scopes accounts:manage,sessions:create,documents:write,templates:write, and for webhooks requests:read,webhooks:manage.'); process.exit(1); }
  process.umask(0o077); // nobody else can read the files of this program
  // THIS STANDS IN FOR YOUR OWN SIGN-IN, and everybody who has it is "Example User". Replace it with the login that your software has.
  // Without it, whoever finds PUBLIC_URL could open the signing screens. Only the webhook works without signing in, because it checks the signature.
  const startKey = randomBytes(24).toString('base64url');
  const signedInUser = req => !req.headers.cookie?.split('; ').includes('example_key=' + startKey) ? null : ({ customer: { id: 'customer-1', name: 'Example Ltd' }, person: { id: 'user-1', name: 'Example User', email: 'user@example.com' } });
  exampleSoftware({ signingUrl: SIGNING_URL, apiKey: SIGNING_API_KEY, signedInUser, publicUrl: PUBLIC_URL, startKey, signedFolder: SIGNED_FOLDER || (PUBLIC_URL && privateFolder()) })
    .listen(Number(PORT), '127.0.0.1', () => console.log(`Open http://localhost:${PORT}/?key=${startKey}`));
}
