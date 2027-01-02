// Usage: node scripts/crash-run.mjs SEED SECONDS [SETTLE_SECONDS]
// Own disposable PostgreSQL 16 container, two built service processes, local SMTP and HTTP.
// The production lease duration is retained. Allow at least 12 minutes for recovery.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID, createPublicKey, verify } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { createServer as tcpServer } from 'node:net';
import { createServer as httpServer } from 'node:http';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { crc32, deflateSync } from 'node:zlib';
import pg from 'pg';
import { PDFDocument } from 'pdf-lib';
import { verifyWebhook, sha256 } from '../examples/outside-client/client.mjs';
import { measurePdf } from '../examples/outside-client/pdf-measurements.mjs';
import { SENDER_CONFIRMATION, SIGNER_CONSENT_VERSION, WebhookEventTypeSchema } from '../dist/contract/index.js';
// Only the outbound destination is substituted, using the public service's injection seam.
// SMTP, HTTP, PDF, database, proof, webhook signing and worker are the real implementations.
if (process.argv[2] === '--service') {
    const { startService } = await import('../dist/index.js');
    const { readConfig } = await import('../dist/config/index.js');
    const receiver = new URL(process.env.CRASH_RECEIVER);
    assert.equal(receiver.hostname, '127.0.0.1');
    assert.equal(receiver.protocol, 'http:');
    const service = await startService(readConfig(), { webhook: {
            resolver: async () => [{ address: '93.184.216.34', family: 4 }],
            async transport({ url, headers, body, signal }) {
                assert.equal(url.origin, 'https://example.com');
                assert.equal(url.pathname, '/crash');
                const reply = await fetch(new URL('/crash', receiver), { method: 'POST', headers, body, signal });
                await reply.arrayBuffer();
                return reply.status;
            },
        } });
    process.once('SIGTERM', () => void service.close());
    process.once('SIGINT', () => void service.close());
}
else
    await trial();
async function trial() {
    const seed = Number(process.argv[2]), duration = Number(process.argv[3]), settling = Number(process.argv[4] ?? 900);
    assert.ok(Number.isSafeInteger(seed) && seed >= 0 && Number.isFinite(duration) && duration > 0 && Number.isFinite(settling) && settling > 0, 'Supply a seed and duration in seconds');
    let state = seed >>> 0;
    function random() { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state / 2 ** 32; }
    const run = promisify(execFile), suffix = randomBytes(5).toString('hex'), container = 'esign-crash-' + suffix;
    const password = randomBytes(24).toString('hex'), role = 'crash_service', errors = [], mail = [], events = [], records = [], logs = [], chaos = [], deliveryFaults = [], sockets = new Set(), instances = [null, null];
    let secret, env, adminUrl, stopAt = Infinity, deadline = Infinity, active = true, nextPort = 0, account, key;
    const counts = { kills: 0, terms: 0, serviceRestarts: 0, databaseRestarts: 0, transportErrors: 0, server500: 0, smtpRefused: 0, smtpDropped: 0, webhookRefused: 0, webhookDropped: 0 };
    const note = (stage, error) => { const message = String(error?.message ?? error); errors.push({ stage, message }); console.log(JSON.stringify({ seed, stage, message })); };
    const listen = async (server) => { await new Promise((r, j) => { server.once('error', j); server.listen(0, '127.0.0.1', r); }); return server.address().port; };
    function failureMode() { const n = random(); return !active ? 'ok' : n < .04 ? 'refuse' : n < .08 ? 'drop' : n < .20 ? 'slow' : 'ok'; }
    const smtp = tcpServer(socket => {
        sockets.add(socket);
        socket.on('close', () => sockets.delete(socket));
        socket.on('error', () => { });
        let buffer = '', data = null, recipient = '';
        socket.write('220 localhost test SMTP\r\n');
        socket.on('data', chunk => {
            buffer += chunk.toString();
            for (let at; (at = buffer.indexOf('\r\n')) >= 0;) {
                const line = buffer.slice(0, at);
                buffer = buffer.slice(at + 2);
                if (data !== null) {
                    if (line !== '.') {
                        data.push(line.startsWith('..') ? line.slice(1) : line);
                        continue;
                    }
                    const raw = data.join('\r\n');
                    data = null;
                    const mode = failureMode();
                    if(mode==='refuse'||mode==='drop')deliveryFaults.push({transport:'smtp',mode,at:Date.now(),requestId:records.find(r=>r.people.some(person=>person.email===recipient))?.id});
                    if (mode === 'refuse') {
                        counts.smtpRefused++;
                        socket.write('451 Try again\r\n');
                        continue;
                    }
                    const id = raw.match(/^Message-ID:\s*(.+)$/im)?.[1]?.trim();
                    const text = raw.replace(/=\r\n/g, '').replace(/=([0-9A-F]{2})/g, (_, x) => String.fromCharCode(parseInt(x, 16)));
                    mail.push({ id, recipient, text, at: Date.now(), mode });
                    if (mode === 'drop') {
                        counts.smtpDropped++;
                        socket.destroy();
                    }
                    else if (mode === 'slow')
                        setTimeout(() => socket.write('250 Accepted\r\n'), 1200);
                    else
                        socket.write('250 Accepted\r\n');
                }
                else if (/^EHLO |^HELO /i.test(line))
                    socket.write('250-localhost\r\n250 8BITMIME\r\n');
                else if (/^MAIL FROM:/i.test(line))
                    socket.write('250 OK\r\n');
                else if (/^RCPT TO:/i.test(line)) {
                    recipient = line.match(/<([^>]+)>/)?.[1];
                    socket.write('250 OK\r\n');
                }
                else if (line === 'DATA') {
                    data = [];
                    socket.write('354 End with dot\r\n');
                }
                else if (line === 'QUIT')
                    socket.end('221 Bye\r\n');
                else
                    socket.write('250 OK\r\n');
            }
        });
    });
    const receiver = httpServer(async (req, res) => {
        try {
            const chunks = [];
            for await (const chunk of req)
                chunks.push(chunk);
            const event = verifyWebhook({ secret, headers: req.headers, rawBody: Buffer.concat(chunks).toString() });
            const mode = failureMode();
            if(mode==='refuse'||mode==='drop')deliveryFaults.push({transport:'webhook',mode,at:Date.now(),requestId:event.data.requestId,deliveryId:req.headers['webhook-id']});
            if (mode === 'refuse') {
                counts.webhookRefused++;
                res.writeHead(503).end();
                return;
            }
            events.push({ event, deliveryId: req.headers['webhook-id'], mode, at: Date.now() });
            if (mode === 'drop') {
                counts.webhookDropped++;
                res.destroy();
                return;
            }
            if (mode === 'slow')
                await delay(2000);
            res.writeHead(204).end();
        }
        catch (error) {
            note('receiver', error);
            res.writeHead(400).end();
        }
    });
    const smtpPort = await listen(smtp), receiverPort = await listen(receiver);
    // Held open together, after the two servers above have theirs, so that no two of the five can be the same.
    const held = [tcpServer(), tcpServer(), tcpServer()], [dbPort, ...ports] = await Promise.all(held.map(listen));
    await Promise.all(held.map(server => new Promise(r => server.close(r))));
    const docker = async (...args) => (await run('docker', args)).stdout.trim();
    const sql = async (text, values = []) => { const db = new pg.Client({ connectionString: adminUrl, connectionTimeoutMillis: 3000 }); await db.connect(); try {
        return (await db.query(text, values)).rows;
    }
    finally {
        await db.end();
    } };
    async function until(fn, label, limit = deadline) { let last; while (Date.now() < limit) {
        try {
            const v = await fn();
            if (v)
                return v;
        }
        catch (e) {
            last = e;
        }
        await delay(300);
    } throw Error(label + ' did not settle' + (last ? ': ' + last.message : '')); }
    async function cli(args, stdin) {
        return new Promise((resolve, reject) => {
            const p = spawn(process.execPath, args, { env: { ...process.env, ...env, ADMIN_DATABASE_URL: adminUrl }, stdio: ['pipe', 'pipe', 'pipe'] });
            let out = '', err = '';
            p.stdout.on('data', b => out += b);
            p.stderr.on('data', b => err += b);
            p.on('error', reject);
            p.on('exit', code => code === 0 ? resolve(out.trim()) : reject(Error('CLI failed: ' + code + ' ' + err.slice(0, 300))));
            p.stdin.end(stdin);
        });
    }
    function start(i) { const child = spawn(process.execPath, ['scripts/crash-run.mjs', '--service'], { env: { ...process.env, ...env, PORT: String(ports[i]) }, stdio: ['ignore', 'pipe', 'pipe'] }); instances[i] = child; for (const stream of [child.stdout, child.stderr])
        createInterface({ input: stream }).on('line', line => { try {
            const entry = JSON.parse(line);
            if (['error', 'warn'].includes(entry.level))
                logs.push({at:Date.now(),...entry});
        }
        catch {
            if (line.trim())
                logs.push({ at: Date.now(), message: 'non_json_service_output' });
        } }); child.on('exit', (code, signal) => { if (instances[i] === child)
        instances[i] = null; if (!child.expected)
        note('unexpected exit', `${i} ${code} ${signal}`); }); return child; }
    async function stop(i, signal) {
        const p = instances[i];
        if (!p)
            return false;
        p.expected = true;
        const done = new Promise(r => p.once('exit', (code, exitSignal) => r({ code, signal: exitSignal })));
        p.kill(signal);
        const timer = new AbortController();
        const exited = await Promise.race([done, delay(45000, false, { signal: timer.signal }).catch(() => false)]);
        timer.abort();
        if (!exited) {
            note('shutdown', 'Service ' + i + ' did not stop within 45 seconds');
            p.kill('SIGKILL');
            counts.kills++;
            await done;
        }
        if (signal === 'SIGKILL')
            counts.kills++;
        else
            counts.terms++;
        return !!exited && (signal === 'SIGKILL' ? exited.signal === 'SIGKILL' : exited.code === 0 && exited.signal === null);
    }
    const ready = () => until(async () => { const results = await Promise.all(ports.map(p => fetch(`http://127.0.0.1:${p}/readyz`, { signal: AbortSignal.timeout(1500) }).then(r => r.ok).catch(() => false))); return results.every(Boolean); }, 'service readiness', Date.now() + 60000);
    async function call(path, { method = 'GET', headers = {}, body, accept = [200], reconcile } = {}) {
        while (Date.now() < deadline) {
            let reply;
            try {
                reply = await fetch(`http://127.0.0.1:${ports[nextPort++ % 2]}${path}`, { method, headers, body, signal: AbortSignal.timeout(12000) });
                const bytes = Buffer.from(await reply.arrayBuffer());
                let json;
                try {
                    json = JSON.parse(bytes);
                }
                catch { }
                if (accept.includes(reply.status))
                    return { json, bytes, status: reply.status };
                if (reply.status === 500)
                    counts.server500++;
                const code = json?.error?.code;
                if (reconcile && [400, 404, 409, 422, 429, 500, 502, 503, 504].includes(reply.status)) {
                    const result = await reconcile();
                    if (result)
                        return result;
                }
                if (![429, 500, 502, 503, 504].includes(reply.status) && code !== 'idempotency_in_progress')
                    throw Object.assign(Error(`${method} ${path.split('?')[0]}: ${reply.status} ${code ?? ''}`), { permanent: true, code, status: reply.status });
                await delay(Math.max(250, Math.min(5000, Number(reply.headers.get('retry-after') ?? 0) * 1000)));
            }
            catch (e) {
                if (e.permanent)
                    throw e;
                counts.transportErrors++;
                if (reconcile) {
                    const result = await reconcile();
                    if (result)
                        return result;
                }
                await delay(300);
            }
        }
        throw Error(`${method} ${path.split('?')[0]} timed out`);
    }
    const api = (path, opts = {}) => call(path, { ...opts, headers: { authorization: 'Bearer ' + key, ...opts.headers } });
    const jbody = value => ({ headers: { 'content-type': 'application/json' }, body: JSON.stringify(value) });
    const requestPath = id => '/v1/signature-requests/' + id;
    const get = async (id) => (await api(requestPath(id))).json;
    const linkCall = (link, tail = '', opts = {}) => { const url = new URL(link); return call('/link' + url.pathname + tail, { ...opts, headers: { authorization: 'Bearer ' + new URLSearchParams(url.hash.slice(1)).get('t'), ...opts.headers } }); };
    function mailed(recipient, kind, previous) { return until(() => { for (const m of mail.filter(m => m.recipient === recipient).reverse()) {
        const link = m.text.match(new RegExp(`http://127\\.0\\.0\\.1:\\d+/${kind}/[^\\s<>"']+#t=[A-Za-z0-9_-]+`))?.[0];
        if (link && link !== previous)
            return link;
    } }, 'mail ' + recipient + ' ' + kind); }
    async function recordedOutcome(link, expected) {
        const { json: outcome } = await linkCall(link, '/outcome');
        if (outcome.signerStatus === expected) return {};
        if (outcome.requestStatus !== 'in_progress' || !['invited', 'viewed'].includes(outcome.signerStatus))
            throw Object.assign(Error('Recorded signing outcome: ' + outcome.signerStatus + ', ' + outcome.requestStatus), { permanent: true });
        return null;
    }
    const png = makePng();
    async function prepareSignature(record, person, link) {
        let { json: view } = await linkCall(link);
        const { bytes } = await linkCall(link, '/document');
        assert.equal(sha256(bytes), view.documentSha256);
        const signature = person.drawn ? { method: 'drawn', imagePng: 'data:image/png;base64,' + png } : { method: 'typed', typedName: person.name };
        return async () => {
            while (Date.now() < deadline) {
                try {
                    await linkCall(link, '', { method: 'POST', ...jbody({ signature, consent: { version: SIGNER_CONSENT_VERSION, accepted: true }, documentSha256: view.documentSha256, printedDate: view.printedDate }), accept: [204], reconcile: () => recordedOutcome(link, 'signed') });
                    person.signed = true;
                    return;
                } catch (error) {
                    if (error.code !== 'date_changed') throw error;
                    const refreshed = (await linkCall(link)).json;
                    assert.equal(refreshed.documentSha256, view.documentSha256);
                    view = refreshed;
                }
            }
            throw Error('Signing date did not settle');
        };
    }
    async function sign(record, person, link) {
        const submit = await prepareSignature(record, person, link);
        await submit();
    }
    async function journey(index) {
        const record = { index, expected: index % 10 === 5 ? 'expired' : index % 5 === 0 ? 'voided' : index % 5 === 1 ? 'declined' : 'completed', people: [], id: null };
        records.push(record);
        try {
            const pdf = await PDFDocument.create();
            pdf.addPage([612, 792]).drawText('Crash trial ' + index, { x: 40, y: 710, size: 24 });
            const bytes = await pdf.save();
            const uploadKey = randomUUID();
            const upload = (await api('/v1/documents?filename=trial.pdf', { method: 'POST', headers: { 'content-type': 'application/pdf', 'idempotency-key': uploadKey }, body: bytes, accept: [201] })).json;
            record.document = upload;
            assert.equal(upload.sha256, sha256(bytes));
            // Replay successful mutations too, to verify the answer survives a restart.
            assert.equal((await api('/v1/documents?filename=trial.pdf', { method: 'POST', headers: { 'content-type': 'application/pdf', 'idempotency-key': uploadKey }, body: bytes, accept: [201] })).json.id, upload.id);
            record.people = Array.from({ length: 2 }, (_, n) => ({ key: 's' + n, name: n ? 'Second signer' : 'First signer', email: `trial-${index}-${n}@example.com`, order: index % 2 ? n + 1 : 1, drawn: n === 1 }));
            const fields = record.people.map((p, n) => ({ signer: p.key, type: 'signature', page: 1, x: 50 + n * 250, y: 200, width: 200, height: 80 }));
            record.fields = fields;
            const createKey = randomUUID(), requestBody = { documentId: upload.id, title: 'Crash trial ' + index, senderName: 'Sender', signers: record.people.map(({ drawn, ...p }) => p), placement: { mode: 'fields', fields: [] }, send: false, senderConfirmation: { version: SENDER_CONFIRMATION.version, accepted: true, confirmedBy: 'Sender' } };
            const createOptions = { method: 'POST', ...jbody(requestBody), headers: { ...jbody(requestBody).headers, 'idempotency-key': createKey }, accept: [201] };
            const request = (await api('/v1/signature-requests', createOptions)).json;
            record.id = request.id;
            assert.equal((await api('/v1/signature-requests', createOptions)).json.id, record.id);
            const path = requestPath(record.id);
            const placement = (await api(path + '/placement-session', { method: 'POST', accept: [201] })).json;
            const { json: placementView } = await linkCall(placement.url);
            await linkCall(placement.url, '/document');
            await linkCall(placement.url, '', { method: 'PUT', ...jbody({ revision: placementView.revision, placement: { mode: 'fields', fields } }), reconcile: async () => {
                const { json: current } = await linkCall(placement.url);
                if (current.revision === placementView.revision) return null;
                const saved = current.placement.fields?.map(({ id, signerId, ...box }) => ({ signer: current.signers.find(s => s.id === signerId)?.key, ...box }));
                assert.deepEqual(saved, fields);
                return { json: current };
            } });
            await api(path + '/send', { method: 'POST', reconcile: async () => { const r = await get(record.id); return r.status !== 'draft' ? { json: r } : null; } });
            let first = await mailed(record.people[0].email, 'sign');
            let replacementForSecond;
            if (index === 2) {
                // Both parallel signers need the new generation after a resend.
                const previousSecond=await mailed(record.people[1].email,'sign');
                await delay(61000);
                await api(path + '/resend', { method: 'POST', reconcile: async () => { const evidence = (await api(path + '/evidence')).json; return evidence.some(e => e.type === 'resent') ? {} : null; } });
                [first,replacementForSecond]=await Promise.all([mailed(record.people[0].email,'sign',first),mailed(record.people[1].email,'sign',previousSecond)]);
                record.resent = true;
            }
            if (record.expected === 'voided')
                await api(path + '/void', { method: 'POST', ...jbody({ reason: 'Trial cancellation' }), reconcile: async () => { const r = await get(record.id); return r.status === 'voided' ? {} : null; } });
            else if (record.expected === 'expired') {
                // Nobody waits for days here. The services find out by themselves that the time is over.
                await until(async () => (await sql(`UPDATE esign.requests SET data=jsonb_set(data,'{request,expiresAt}',to_jsonb(to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')))
                  WHERE id=$1 AND data->'request'->>'status'='in_progress' RETURNING id`, [record.id])).length, 'end of time ' + index);
                await until(async () => (await get(record.id)).status === 'expired', 'expiry ' + index);
            }
            else if (record.expected === 'declined')
                await linkCall(first, '/decline', { method: 'POST', ...jbody({ reason: 'Trial refusal' }), accept: [204], reconcile: () => recordedOutcome(first, 'declined') });
            else if (index % 2) {
                await sign(record, record.people[0], first);
                await sign(record, record.people[1], await mailed(record.people[1].email, 'sign'));
            }
            else {
                const submissions = await Promise.all([
                    prepareSignature(record, record.people[0], first),
                    Promise.resolve(replacementForSecond??mailed(record.people[1].email, 'sign')).then(link => prepareSignature(record, record.people[1], link)),
                ]);
                // Both readers have the entire document before either submits.
                await Promise.all(submissions.map(submit => submit()));
            }
            record.acknowledged = true;
            if (record.expected === 'completed' && index % 3 === 0) {
                const terminal = await until(async () => { const r = await get(record.id); return r.status === 'completed' && r; }, 'completion ' + index);
                const sealed = (await api(path + '/files/sealed')).bytes;
                assert.equal(sha256(sealed), terminal.hashes.sealed);
                record.liveDownload = true;
            }
        }
        catch (e) {
            note('journey ' + index, e);
        }
    }
    async function audit(record) {
        if (!record.id)
            return;
        const path = requestPath(record.id), result = await get(record.id);
        record.actual = result.status;
        assert.equal(result.status, record.expected);
        assert.ok(record.acknowledged);
        const evidence = (await api(path + '/evidence')).json;
        assert.equal(evidence.filter(e => e.type === 'created').length, 1);
        assert.equal(evidence.filter(e => e.type === 'sent').length, 1);
        assert.ok(evidence.some(e => e.type === 'placement_changed'));
        assert.ok(evidence.findIndex(e => e.type === 'created') < evidence.findIndex(e => e.type === 'sent'));
        for (const type of ['completed', 'declined', 'voided', 'expired'])
            assert.equal(evidence.filter(e => e.type === type).length, record.expected === type ? 1 : 0);
        if (record.resent)
            assert.equal(evidence.filter(e => e.type === 'resent').length, 1);
        assert.equal(new Set(evidence.map(e => e.id)).size, evidence.length);
        for (let i = 1; i < evidence.length; i++)
            assert.ok(evidence[i].occurredAt >= evidence[i - 1].occurredAt, 'Evidence time went backwards');
        for (const person of record.people) {
            const signer = result.signers.find(s => s.key === person.key);
            const signed = evidence.filter(e => e.type === 'signed' && e.signerId === signer.id);
            assert.equal(signed.length, person.signed ? 1 : 0);
            if (person.signed)
                assert.ok(evidence.some(e => e.type === 'document_delivered' && e.signerId === signer.id && e.occurredAt <= signed[0].occurredAt));
        }
        const expectedEvents = { sent: 'request.sent', document_delivered: 'request.viewed', signed: 'request.signer_signed', completed: 'request.completed', declined: 'request.declined', voided: 'request.voided', expired: 'request.expired' };
        const expectedCounts = new Map();
        for (const e of evidence) {
            const type = expectedEvents[e.type];
            if (type) {
                const key = JSON.stringify([type, e.signerId ?? null]);
                expectedCounts.set(key, (expectedCounts.get(key) ?? 0) + 1);
            }
        }
        const delivered = new Map();
        for (const { event } of events.filter(x => x.event.data.requestId === record.id)) {
            const key = JSON.stringify([event.type, event.data.signerId ?? null]);
            if (!delivered.has(key))
                delivered.set(key, new Set());
            delivered.get(key).add(event.id);
        }
        for (const [identity, count] of expectedCounts)
            assert.equal(delivered.get(identity)?.size ?? 0, count, 'Wrong event count ' + identity);
        for (const identity of delivered.keys())
            assert.ok(expectedCounts.has(identity), 'Unexpected event ' + identity);
        if (result.status === 'completed') {
            const files = {};
            for (const kind of ['original', 'presented', 'sealed', 'certificate', 'proof']) {
                files[kind] = (await api(path + '/files/' + kind)).bytes;
                assert.equal(sha256(files[kind]), result.hashes[kind]);
            }
            const proof = JSON.parse(files.proof);
            const keys = (await call('/.well-known/esign-proof-keys.json')).json.keys;
            const raw = Buffer.from(keys.find(k => k.keyId === proof.keyId).publicKey, 'base64url');
            assert.equal(sha256(raw).slice(0, 16), proof.keyId);
            const pub = createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), raw]), format: 'der', type: 'spki' });
            const payload = Buffer.from(proof.payload, 'base64url');
            assert.ok(verify(null, payload, pub, Buffer.from(proof.signature, 'base64url')));
            const data = JSON.parse(payload);
            assert.equal(data.requestId, record.id);
            for (const kind of ['original', 'presented', 'sealed', 'certificate'])
                assert.equal(data[kind + 'Sha256'], sha256(files[kind]));
            const certificate = await measurePdf(files.certificate);
            assert.ok(certificate.length > 0);
            const certificateText = certificate.flatMap(page => page.texts.map(mark => mark.text)).join(' ');
            for (const person of record.people) assert.ok(certificateText.includes(person.name));
            const pages = await measurePdf(files.sealed);
            assert.equal(pages.length, 1);
            const typed = pages[0].texts.find(t => t.text === 'First signer');
            assert.ok(typed);
            assert.equal(pages[0].images.length, 1);
            for (const [mark, box] of [[typed, record.fields[0]], [pages[0].images[0], record.fields[1]]]) {
                const [x, y, r, b] = mark.bounds;
                assert.ok(x >= box.x - 2 && y >= box.y - 2 && r <= box.x + box.width + 2 && b <= box.y + box.height + 2);
            }
            for (const p of record.people) {
                const link = await mailed(p.email, 'files');
                const { json: view } = await linkCall(link);
                for (const file of view.files) {
                    const { bytes } = await linkCall(link, '/' + file.file);
                    assert.equal(sha256(bytes), file.sha256);
                    assert.equal(sha256(bytes), result.hashes[file.file]);
                }
            }
        }
        // How it ended. The words of an email can change, so what counts is its Message-ID: it says for which request, signer and ending it is.
        const secrets = (await sql("SELECT data->'signerSecrets' AS secrets FROM esign.requests WHERE id=$1", [record.id]))[0].secrets;
        for (const p of record.people) {
            const signer = result.signers.find(s => s.key === p.key), mine = mail.filter(m => m.recipient === p.email);
            const files = secrets.find(s => s.signerId === signer.id).filesTokenHash;
            const id = '<' + sha256(Buffer.from(record.id + '.' + signer.id + '.' + result.status + (result.status === 'completed' ? '.' + files.slice(0, 16) : ''))) + '@example.com>';
            const invited = mine.some(m => m.text.includes('/sign/')), endings = [...new Set(mine.filter(m => !m.text.includes('/sign/')).map(m => m.id))];
            // Whoever declined knows it. An invitation that never arrived may have been tried, and then there can be an email or not.
            const wanted = signer.status === 'declined' ? [] : result.status === 'completed' || invited ? [id] : endings.length ? [id] : [];
            assert.deepEqual(endings, wanted, 'Wrong emails about the end for ' + p.key + ' (' + result.status + ')');
        }
        record.checked = true;
    }
    try {
        await docker('run', '-d', '--rm', '--name', container, '-e', 'POSTGRES_PASSWORD=' + password, '-p', `127.0.0.1:${dbPort}:5432`, 'postgres:16-trixie');
        adminUrl = `postgres://postgres:${password}@127.0.0.1:${dbPort}/postgres`;
        await until(async () => { await sql('SELECT 1'); return true; }, 'database readiness', Date.now() + 60000);
        await sql(`CREATE ROLE ${role} LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD '${password}'`);
        env = { DATABASE_URL: `postgres://${role}:${password}@127.0.0.1:${dbPort}/postgres`, BASE_URL: `http://127.0.0.1:${ports[0]}`, LINK_KEY: randomBytes(32).toString('base64'), WEBHOOK_ENCRYPTION_KEY: randomBytes(32).toString('base64'), PROOF_SIGNING_KEY: randomBytes(32).toString('base64'), PROOF_RETIRED_PUBLIC_KEYS: '', SMTP_HOST: '127.0.0.1', SMTP_PORT: String(smtpPort), SMTP_FROM: 'sender@example.com', CRASH_RECEIVER: `http://127.0.0.1:${receiverPort}`, TRUST_PROXY: 'false', ACCOUNT_EMAILS_PER_DAY: '10000', PORT: String(ports[0]) };
        await cli(['dist/index.js', 'migrate']);
        account = await cli(['dist/index.js', 'create-account', 'Crash trial']);
        key = JSON.parse(await cli(['dist/index.js', 'create-key', account, 'Crash key', 'documents:write,documents:read,requests:write,requests:read,webhooks:manage'])).plaintext;
        start(0);
        start(1);
        await ready();
        deadline = Date.now() + 60000;
        secret = (await api('/v1/webhook-endpoints', { method: 'POST', ...jbody({ url: 'https://example.com/crash', events: WebhookEventTypeSchema.options }), accept: [201] })).json.secret;
        stopAt = Date.now() + duration * 1000;
        deadline = stopAt + settling * 1000;
        console.log(JSON.stringify({ seed, duration, settling, started: true }));
        const progress = setInterval(() => console.log(JSON.stringify({ seed, progress: true, requests: records.length, acknowledged: records.filter(r => r.acknowledged).length, counts, mail: mail.length, events: events.length })), 30000);
        progress.unref();
        const required = duration >= 30 ? ['kill', 'term', 'database'] : [];
        const order = [...required];
        for (let i = order.length - 1; i > 0; i--) {
            const j = Math.floor(random() * (i + 1));
            [order[i], order[j]] = [order[j], order[i]];
        }
        const startedAt = stopAt - duration * 1000;
        const scheduled = order.map((mode, i) => ({ mode, at: startedAt + (i + .25 + random() * .5) * duration * 250 }));
        let requiredPending = scheduled.length > 0;
        async function disrupt(mode) {
            const targets = mode === 'database' ? [] : mode === 'kill' && random() < .35 ? [0, 1] : [Math.floor(random() * 2)];
            const entry = { at: Date.now(), mode, targets, completed: false };
            chaos.push(entry);
            if (mode === 'database') {
                await docker('restart', container);
                await until(async () => { await sql('SELECT 1'); return true; }, 'database restart', Date.now() + 60000);
                counts.databaseRestarts++;
            } else {
                const stopped = await Promise.all(targets.map(i => stop(i, mode === 'term' ? 'SIGTERM' : 'SIGKILL')));
                for (const i of targets) {
                    start(i);
                    counts.serviceRestarts++;
                }
                await ready();
                if (!stopped.every(Boolean)) throw new Error('Disruption did not complete: ' + mode);
            }
            entry.completed = true;
        }
        const disruption = (async () => {
            // A slow restart may consume the nominal duration. Finish all required
            // disruptions with the workload still running before settling.
            for (const plan of scheduled) {
                await delay(Math.max(0, plan.at - Date.now()));
                await disrupt(plan.mode).catch(e => note('disruption', e));
            }
            requiredPending = false;
            while (Date.now() < stopAt) {
                await delay(Math.min(stopAt - Date.now(), 8000 + Math.floor(random() * 10000)));
                if (Date.now() >= stopAt) break;
                const mode = random() < .25 ? 'term' : random() < .2 ? 'database' : 'kill';
                await disrupt(mode);
            }
        })().catch(e => note('disruption', e)).finally(() => {
            requiredPending = false;
            active = false;
            for (const mode of required)
                if (!chaos.some(c => c.mode === mode && c.completed)) note('missing disruption', 'Required disruption did not complete: ' + mode);
        });
        let next = 0;
        const lanes = Array.from({ length: 6 }, async () => { while (Date.now() < stopAt || requiredPending) {
            await journey(next++);
            await delay(200);
        } });
        await disruption;
        await Promise.all(lanes);
        clearInterval(progress);
        active = false;
        await until(async () => { const jobs = await sql('SELECT count(*)::int AS count,count(*) FILTER (WHERE NOT failed)::int AS live FROM esign.jobs'); return jobs[0].count === 0 || jobs[0].live === 0; }, 'job queue').catch(e => note('settling', e));
        // A failed queue must not prevent independent audits from reporting all faults.
        deadline = Math.max(deadline, Date.now() + Math.max(120000, records.length * 6000));
        for (const r of records)
            try {
                await audit(r);
            }
            catch (e) {
                note('audit ' + r.index, e);
            }
        const dbRequests = await sql('SELECT id,data FROM esign.requests');
        const documents = await sql('SELECT id,data FROM esign.documents');
        const blobs = await sql('SELECT id FROM esign.blobs');
        for (const r of records) {
            if (r.id && !dbRequests.some(x => x.id === r.id))
                note('lost request', r.id);
            if (r.document && !documents.some(x => x.id === r.document.id))
                note('lost upload', r.document.id);
        }
        const knownDocuments = new Set(records.map(r => r.document?.id));
        for (const document of documents)
            if (!knownDocuments.has(document.id)) note('unacknowledged upload', document.id);
        const ids = new Set(records.map(r => r.id));
        for (const r of dbRequests)
            if (!ids.has(r.id))
                note('unacknowledged request', r.id);
        const referenced = new Set();
        for (const { data: d } of documents) {
            referenced.add(d.blobKey);
            referenced.add(d.presentedBlobKey);
        }
        for (const { data: r } of dbRequests) {
            referenced.add(r.sealedBlobKey);
            referenced.add(r.certificateBlobKey);
            for (const s of r.signerSecrets)
                referenced.add(s.signature?.imageBlobKey);
        }
        for (const b of blobs)
            if (!referenced.has(b.id))
                note('orphan blob', b.id);
        const deletionTrials = [records.find(r => r.checked && r.expected === 'completed'), records.find(r => r.checked && r.expected !== 'completed')].filter(Boolean);
        for (const r of deletionTrials)
            try {
                await cli(['dist/cli/index.js', 'delete-request', account, r.id, 'Crash trial deletion'], r.id + '\n');
                assert.equal((await api(requestPath(r.id), { accept: [404] })).status, 404);
                await cli(['dist/cli/index.js', 'delete-document', account, r.document.id, 'Crash trial deletion'], r.document.id + '\n');
                assert.equal((await api('/v1/documents/' + r.document.id, { accept: [404] })).status, 404);
                assert.equal((await sql('SELECT count(*)::int AS count FROM esign.deletions WHERE id=ANY($1::text[])', [[r.id, r.document.id]]))[0].count, 2);
                const stored = dbRequests.find(row => row.id === r.id).data;
                const document = documents.find(row => row.id === r.document.id).data;
                const fileKeys = [document.blobKey, document.presentedBlobKey, stored.sealedBlobKey, stored.certificateBlobKey, ...stored.signerSecrets.map(s => s.signature?.imageBlobKey)].filter(Boolean);
                assert.equal((await sql('SELECT count(*)::int AS count FROM esign.blobs WHERE id=ANY($1::text[])', [fileKeys]))[0].count, 0);
                assert.equal((await sql('SELECT count(*)::int AS count FROM esign.evidence WHERE request_id=$1', [r.id]))[0].count, 0);
                r.deleted = true;
            }
            catch (e) {
                note('deletion ' + r.index, e);
            }
        const orphans = await sql(`WITH refs AS (
            SELECT data->>'blobKey' key FROM esign.documents UNION SELECT data->>'presentedBlobKey' FROM esign.documents
            UNION SELECT data->>'sealedBlobKey' FROM esign.requests UNION SELECT data->>'certificateBlobKey' FROM esign.requests
            UNION SELECT s->'signature'->>'imageBlobKey' FROM esign.requests CROSS JOIN LATERAL jsonb_array_elements(data->'signerSecrets') s
          ) SELECT id FROM esign.blobs b WHERE NOT EXISTS(SELECT 1 FROM refs WHERE key=b.id)`);
        for (const row of orphans) note('orphan blob after deletion', row.id);
        const remaining = await sql('SELECT data,failed,attempt,tries FROM esign.jobs');
        if (remaining.length)
            note('pending jobs', JSON.stringify(remaining.map(j => ({ kind: j.data.kind, failed: j.failed, attempt: j.attempt, tries: j.tries }))));
    }
    catch (e) {
        note('trial', e);
    }
    finally {
        active = false;
        await Promise.all(instances.map((_, i) => stop(i, 'SIGTERM')));
        for (const s of sockets)
            s.destroy();
        smtp.close();
        receiver.closeAllConnections();
        receiver.close();
        await docker('rm', '-f', container).catch(() => { });
        const repeats = mail.filter((m, i) => mail.findIndex(x => x.id === m.id) !== i);
        for (const m of repeats) {
            const first = mail.find(x => x.id === m.id);
            if (first.mode !== 'drop' && !chaos.some(c => c.mode !== 'term' && c.at >= first.at && c.at <= m.at))
                note('unexplained duplicate mail', m.id);
        }
        const eventIds = new Map();
        for (const { event } of events) {
            const identity = JSON.stringify([event.type, event.data.requestId, event.data.signerId]);
            if (eventIds.has(identity) && eventIds.get(identity) !== event.id && event.type !== 'request.viewed')
                note('changed event identity', identity);
            eventIds.set(identity, event.id);
        }
        const eventRepeats = events.length - new Set(events.map(e => e.event.id)).size;
        const eventBodies = new Map(), deliveryIds = new Map(), deliveryEvents = new Map();
        for (const { event, deliveryId } of events) {
            if (deliveryIds.has(event.id) && deliveryIds.get(event.id) !== deliveryId) note('webhook delivery identity changed', event.id);
            if (deliveryEvents.has(deliveryId) && deliveryEvents.get(deliveryId) !== event.id) note('webhook delivery identity reused', deliveryId);
            deliveryIds.set(event.id, deliveryId);
            deliveryEvents.set(deliveryId, event.id);
            const body = JSON.stringify(event);
            if (eventBodies.has(event.id) && eventBodies.get(event.id) !== body)
                note('webhook payload changed', event.id);
            eventBodies.set(event.id, body);
        }
        const databaseFaults = chaos.filter(c => c.mode === 'database');
        const databaseLabels = new Set(['database_unavailable', 'database_idle_connection_failed', 'blob_idle_connection_failed', 'job_claim_failed', 'job_result_failed', 'job_lease_renewal_failed', 'expiry_failed', 'cleanup_failed', 'unexpected_http_error']);
        for (const log of logs) {
            const duringRestart=databaseFaults.some(c=>log.at>=c.at&&log.at-c.at<30000);
            const databaseRelated=duringRestart&&(databaseLabels.has(log.message)||(['signing_job_failed','job_retry'].includes(log.message)&&log.code==='unavailable')||(log.message==='webhook_delivery_failed'&&(log.reason==='endpoint_lookup_failed'||log.code==='unavailable')));
            const deliveryRelated=['job_retry','signing_job_failed','webhook_delivery_failed'].includes(log.message)&&deliveryFaults.some(f=>log.at>=f.at&&log.at-f.at<30000&&((f.transport==='smtp'&&['invite_signer','notify_outcome'].includes(log.kind)&&f.requestId===log.requestId)||(f.transport==='webhook'&&(log.kind==='deliver_event'||log.message==='webhook_delivery_failed')&&(f.deliveryId===log.deliveryId||f.requestId===log.requestId))));
            const shutdownRelated=log.message==='shutdown_drain_timeout'&&Boolean(log.kind)&&chaos.some(c=>c.mode==='term'&&log.at-c.at>=29000&&log.at-c.at<35000);
            if (!databaseRelated && !deliveryRelated && !shutdownRelated)
                note('unexplained service log', JSON.stringify(log));
        }
        console.log(JSON.stringify({ seed, duration, counts, chaos, deliveryFaults, requests: records.length, created: records.filter(r => r.id).length, acknowledged: records.filter(r => r.acknowledged).length, checked: records.filter(r => r.checked).length, liveDownloads: records.filter(r => r.liveDownload).length, deleted: records.filter(r => r.deleted).length, mail: mail.length, repeatedEmails: repeats.length, events: events.length, repeatedEvents: eventRepeats, states: records.map(r => ({ index: r.index, expected: r.expected, actual: r.actual })), logs, errors }, null, 2));
        if (errors.length || counts.server500)
            process.exitCode = 1;
    }
}
function makePng() {
    const width = 120, height = 60, raw = Buffer.alloc((width + 1) * height, 255);
    for (let y = 0; y < height; y++) {
        raw[y * (width + 1)] = 0;
        for (let x = 8; x < 112; x++)
            if (Math.abs(y - (15 + x / 4)) < 3)
                raw[y * (width + 1) + 1 + x] = 0;
    }
    const chunk = (type, data) => { const t = Buffer.from(type), length = Buffer.alloc(4), check = Buffer.alloc(4); length.writeUInt32BE(data.length); check.writeUInt32BE(crc32(Buffer.concat([t, data]))); return Buffer.concat([length, t, data, check]); };
    const header = Buffer.alloc(13);
    header.writeUInt32BE(width);
    header.writeUInt32BE(height, 4);
    header[8] = 8;
    return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]).toString('base64');
}
