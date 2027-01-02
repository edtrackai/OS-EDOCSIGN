// Usage: TEST_DATABASE_URL=postgres://...@localhost/... node scripts/load-run.mjs [built checkout]
// Requires Docker, a local PostgreSQL administrator, Node 22 and a built checkout.
// LOAD_VIA_PROXY=1 runs the ordinary signing workload through the production Caddy configuration.
// LOAD_ALLOW_RSS_WATCHDOG=1 permits a measured RSS stop threshold if the host cannot apply a dedicated cgroup.
// All destinations are local and the trial creates and deletes its own database and role.
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { createServer, request as httpRequest } from 'node:http';
import { createServer as tcpServer } from 'node:net';
import { request as httpsRequest } from 'node:https';
import { realpath } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolve, dirname } from 'node:path';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { createInterface } from 'node:readline';
import { crc32, deflateSync } from 'node:zlib';
import pg from 'pg';
import { PDFDocument, PDFName } from 'pdf-lib';
import { verifyWebhook } from '../examples/outside-client/client.mjs';
const run = promisify(execFile), root = resolve(process.argv[2] ?? '.');
const source = dirname(fileURLToPath(import.meta.url));
const dbUrl = new URL(process.env.TEST_DATABASE_URL ?? '');
if (!['postgres:', 'postgresql:'].includes(dbUrl.protocol) || !['127.0.0.1', 'localhost'].includes(dbUrl.hostname))
    throw new Error('TEST_DATABASE_URL must name a local test administrator');
const { SENDER_CONFIRMATION, SIGNER_CONSENT_VERSION } = await import(pathToFileURL(resolve(root, 'dist/contract/index.js')));
const viaProxy = process.env.LOAD_VIA_PROXY === '1';
const proxyPort = 8443;
let proxyCertificate, proxyEnvironment, proxyStarted = false;
const MiB = 1024 * 1024, memoryLimit = 1024 * MiB, duration = 300000, cooldown = 25000;
const suffix = randomBytes(6).toString('hex'), database = 'load_' + suffix, role = 'load_service_' + suffix, container = 'esign-load-' + suffix;
const password = randomBytes(24).toString('hex'), adminUrl = new URL(dbUrl);
adminUrl.pathname = '/' + database;
const serviceUrl = new URL(adminUrl);
serviceUrl.username = role;
serviceUrl.password = password;
const digest = b => createHash('sha256').update(b).digest('hex');
const metrics = new Map(), failures = [], hundreds = [], gatewayErrors = [], received = [], mail = [], expected = new Map(), secrets = new Map(), accounts = [];
const samples = [], dbSamples = [], diagnostics = new Map();
let child, exit, loadLimit, deadline = Infinity, dbCreated = false, roleCreated = false, receiver, servicePort;
let pendingJobs=[], hasBeenReady=false;
const abort = new AbortController();
const admin = new pg.Client({ connectionString: dbUrl.toString() });
const sleep = ms => delay(ms, undefined, { signal: abort.signal });
function metric(kind) {
    if(!metrics.has(kind))metrics.set(kind,{times:[],headers:[],status:{},retry:0,retriedCalls:0,recovered:0,failed:0,transportErrors:{}});
    return metrics.get(kind);
}
const note = (kind, message) => failures.push({ kind, message });
function rawCall(path, { method = 'GET', headers = {}, body, ip = '127.0.0.1', slow = false, signal = abort.signal } = {}) {
    if (!path.startsWith('/') || path.startsWith('//'))
        throw new Error('Only a local service path is allowed');
    return new Promise((resolve, reject) => {
        const started = performance.now();
        let hasResponse=false;
        const transport = viaProxy ? httpsRequest : httpRequest;
        const target = viaProxy ? { hostname: 'localhost', family: 4, port: proxyPort, ca: proxyCertificate, rejectUnauthorized: true } : { hostname: '127.0.0.1', port: servicePort };
        const req = transport({ ...target, path, method, headers, localAddress: ip, signal }, async (response) => {
            hasResponse=true;
            if(response.statusCode===500)hundreds.push({method,path,at:new Date().toISOString()});
            if(viaProxy && hasBeenReady && [502,504].includes(response.statusCode))gatewayErrors.push({status:response.statusCode,method,path,at:new Date().toISOString()});
            try {
                const headerMs = performance.now() - started;
                const chunks = [];
                let size = 0;
                const hash = createHash('sha256');
                let start = Date.now();
                for await (const chunk of response) {
                    size += chunk.length;
                    hash.update(chunk);
                    if (!slow || response.statusCode !== 200)
                        chunks.push(chunk);
                    else
                        await sleep(Math.max(0, Math.ceil(size / 131072 * 1000) - (Date.now() - start)));
                }
                resolve({ status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks), headerMs, size, hash: hash.digest('hex') });
            }
            catch (error) {
                reject(error);
            }
        });
        req.once('error',error=>{if(!hasResponse)reject(error);});
        req.end(body);
    });
}
async function call(kind, path, options = {}, retry = true) {
    const m = metric(kind);
    let retried = false;
    while (Date.now() < deadline && !abort.signal.aborted) {
        const start = performance.now();
        let result;
        try {
            result = await rawCall(path, options);
        }
        catch (error) {
            const code=error.code??'connection_error';
            m.transportErrors[code]=(m.transportErrors[code]??0)+1;
            // Uploads carry the same idempotency key on every attempt. A closed socket
            // while the body is being sent may hide an early overload response.
            if(kind==='upload'&&['EPIPE','ECONNRESET'].includes(code)&&!abort.signal.aborted){
                if(!retried)m.retriedCalls++;
                retried=true;
                await sleep(5000);
                continue;
            }
            m.failed++;
            throw error;
        }
        m.times.push(performance.now() - start);
        m.headers.push(result.headerMs);
        m.status[result.status] = (m.status[result.status] ?? 0) + 1;
        if ((result.status === 429 || result.status === 503) && retry) {
            m.retry++;
            if (!retried)
                m.retriedCalls++;
            retried = true;
            await sleep(Math.max(1, Number(result.headers['retry-after']) || 1) * 1000);
            continue;
        }
        if (retried && result.status >= 200 && result.status < 300)
            m.recovered++;
        return result;
    }
    m.failed++;
    throw new Error('Load deadline reached');
}
const json = result => JSON.parse(result.body.toString('utf8'));
function ok(result, status) {
    if (result.status !== status) {
        let code = '';
        try {
            code = json(result).error?.code ?? '';
        }
        catch { }
        throw new Error(`Expected ${status}, received ${result.status} ${code}`.trim());
    }
    return result;
}
const auth = (account, extra = {}) => ({ authorization: 'Bearer ' + account.key, ...extra });
const jsonHeaders = { 'content-type': 'application/json' };
const body = value => Buffer.from(JSON.stringify(value));
async function ready() { for (let i = 0; i < 60; i++) {
    if (exit !== undefined)
        throw new Error('Service exited before readiness');
    try {
        if ((await rawCall('/readyz')).status === 200) {
            hasBeenReady = true;
            return;
        }
    }
    catch { }
    await delay(1000);
} throw new Error('Service did not become ready'); }
async function cli(args, env) { const { stdout } = await run(process.execPath, [resolve(root, 'dist/index.js'), ...args], { env: { ...process.env, ...env } }); return stdout.trim(); }
async function port() { const s = tcpServer(); await new Promise(r => s.listen(0, '127.0.0.1', r)); const p = s.address().port; await new Promise(r => s.close(r)); return p; }
async function pdf(size) {
    const doc = await PDFDocument.create();
    const page = doc.addPage();
    page.drawText('Load trial document');
    if (size > 4096) {
        const bytes = Buffer.concat([Buffer.from('%'), Buffer.from(randomBytes(Math.floor((size - 2048) * 3 / 4)).toString('base64')), Buffer.from('\n')]);
        const stream = doc.context.register(doc.context.stream(bytes));
        page.node.addContentStream(stream);
    }
    return doc.save({ useObjectStreams: false });
}
function png() {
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
const drawn = png();
async function invitation(email) { while (Date.now() < deadline) {
    const m = mail.find(m => m.to.email === email && m.text.includes('/sign/'));
    if (m)
        return m.text.match(viaProxy ? /https:\/\/localhost:8443\/sign\/[^\s]+/ : /http:\/\/127\.0\.0\.1:\d+\/sign\/[^\s]+/)?.[0];
    await sleep(100);
} throw new Error('Invitation not received'); }
async function signing(account, record, n, email) {
    const link = new URL(await invitation(email));
    const ip = `127.0.2.${account.index * 10 + n + 1}`, headers = { authorization: 'Bearer ' + new URLSearchParams(link.hash.slice(1)).get('t') };
    const path = '/link' + link.pathname;
    let view = json(ok(await call('open', path, { ip, headers }), 200));
    const shown = ok(await call('read', path + '/document', { ip, headers }), 200);
    if (shown.hash !== view.documentSha256)
        throw new Error('Presented hash mismatch');
    const signature = n % 2 ? { method: 'drawn', imagePng: 'data:image/png;base64,' + drawn } : { method: 'typed', typedName: view.signerName };
    const kind = n % 2 ? 'sign-drawn' : 'sign-typed';
    const stats = metric(kind);
    let retried = false;
    const recorded = () => { if (retried) stats.recovered++; record.signed = true; };
    while (Date.now() < deadline) {
        let reply;
        try {
            reply = await call(kind, path, { method: 'POST', ip, headers: { ...headers, ...jsonHeaders }, body: body({ signature, consent: { version: SIGNER_CONSENT_VERSION, accepted: true }, documentSha256: view.documentSha256, printedDate: view.printedDate }) }, false);
        } catch (error) {
            if (abort.signal.aborted) throw error;
        }
        if (reply?.status === 204) { recorded(); return; }
        const outcome = json(ok(await call('sign-outcome', path + '/outcome', { ip, headers }), 200));
        if (outcome.signerStatus === 'signed') { recorded(); return; }
        if (outcome.requestStatus !== 'in_progress' || !['invited', 'viewed'].includes(outcome.signerStatus))
            throw new Error('Recorded signing outcome: ' + outcome.signerStatus + ', ' + outcome.requestStatus);
        if (reply?.status === 409 && json(reply).error?.code === 'date_changed') {
            const refreshed = json(ok(await call('open', path, { ip, headers }), 200));
            if (refreshed.documentSha256 !== view.documentSha256) throw new Error('Presented hash changed');
            view = refreshed;
        } else if (!reply || [429, 500, 502, 503, 504].includes(reply.status)) {
            await sleep(Math.max(1, Number(reply?.headers['retry-after']) || 1) * 1000);
        } else {
            ok(reply, 204);
        }
        if (reply && [429, 503].includes(reply.status)) stats.retry++;
        if (!retried) { retried = true; stats.retriedCalls++; }
    }
    throw new Error('Signing deadline reached');
}
async function accountWork(account, size) {
    try {
        const bytes = await pdf(size);
        account.uploadBytes = bytes.length;
        const upload = json(ok(await call('upload', '/v1/documents?filename=load.pdf', { method: 'POST', ip: account.ip, headers: auth(account, { 'content-type': 'application/pdf', 'idempotency-key': randomUUID() }), body: bytes }), 201));
        account.upload = upload.id;
        const jobs = Array.from({ length: 10 }, async (_, n) => {
            const email = `signer-${account.index}-${n}@example.com`;
            const record = expected.get(email);
            try {
                const data = json(ok(await call('create', '/v1/signature-requests', { method: 'POST', ip: account.ip, headers: auth(account, { ...jsonHeaders, 'idempotency-key': randomUUID() }), body: body({ documentId: upload.id, title: 'Load agreement', senderName: 'Sender', signers: [{ key: 'one', name: 'Signer', email, order: 1 }], senderConfirmation: { version: SENDER_CONFIRMATION.version, accepted: true, confirmedBy: 'Sender' } }) }), 201));
                record.id = data.id;
                const slowReaders = account.index < 15 && n < 2 ? call('slow-read', `/v1/signature-requests/${data.id}/files/presented`, { ip: `127.0.4.${account.index * 2 + n + 1}`, headers: auth(account), slow: true }).then(r => { ok(r, 200); if (r.hash !== upload.presentedSha256)
                    throw Error('Slow download hash mismatch'); record.slow = true; }) : Promise.resolve();
                await Promise.all([signing(account, record, n, email), slowReaders]);
            }
            catch (error) {
                record.error = error.message;
                note('journey', `${email}: ${error.message}`);
            }
        });
        await Promise.all(jobs);
    }
    catch (error) {
        note('upload', `Account ${account.index}: ${error.message}`);
    }
}
async function rude() { while (Date.now() < deadline && !abort.signal.aborted) {
    try {
        await call('invalid', '/v1/signature-requests', { method: 'POST', ip: '127.0.3.1', headers: { authorization: 'Bearer invalid', ...jsonHeaders }, body: Buffer.from('{') }, false);
    }
    catch {
        break;
    }
} }
async function poll() { for (const account of accounts) {
    try {
        const response = ok(await call('list', '/v1/signature-requests?limit=100', { ip: account.ip, headers: auth(account) }, false), 200);
        for (const item of json(response).data) {
            const record = expected.get(item.signers[0]?.email);
            if (record) {
                record.status = item.status;
                record.hashes = item.hashes;
                record.id ??= item.id;
                record.ids ??= new Set();
                record.ids.add(item.id);
                record.signerStatus = item.signers[0]?.status;
            }
        }
    }
    catch (error) {
        if (Date.now() < deadline)
            note('poll', `Account ${account.index}: ${error.message}`);
    }
} }
async function countConnections() { try {
    const row = (await admin.query('SELECT count(*)::int AS count FROM pg_stat_activity WHERE datname=$1 AND usename=$2', [database, role])).rows[0];
    dbSamples.push(row.count);
}
catch { } }
function summary() {
    const kind = {};
    for (const [name, m] of metrics) {
        const times = [...m.times].sort((a, b) => a - b);
        kind[name] = { calls: times.length, medianMs: Math.round(times[Math.floor(times.length / 2)] ?? 0), slowestMs: Math.round(times.at(-1) ?? 0), medianHeadersMs: Math.round([...m.headers].sort((a, b) => a - b)[Math.floor(m.headers.length / 2)] ?? 0), statuses: m.status, retryReplies: m.retry, retriedCalls: m.retriedCalls, recoveredCalls: m.recovered, unrecoveredCalls: m.retriedCalls - m.recovered, failedCalls: m.failed, transportErrors:m.transportErrors };
    }
    const records = [...expected.values()], counts = Object.fromEntries(['completed', 'completing', 'in_progress', 'draft'].map(s => [s, records.filter(r => r.status === s).length]));
    const wrong = records.filter(r => !r.id || r.status !== 'completed' || !r.signed || r.signerStatus !== 'signed' || r.evidenceCount !== 1 || r.completionCount !== 1 || (r.needsSlow && !r.slow)).map(r => ({ email: r.email, id: r.id, status: r.status, signed: r.signed, slow: r.slow, evidenceCount: r.evidenceCount, completionCount: r.completionCount, error: r.error }));
    const duplicateMail = mail.filter((m, i) => mail.findIndex(x => x.messageId === m.messageId) !== i).length;
    const doubledMailRecipients=records.filter(record=>mail.filter(m=>m.to.email===record.email).length>2).map(record=>record.email);
    const countsByEvent = new Map();
    for (const event of received) {
        const key = event.path + ':' + event.event.data.requestId + ':' + event.event.type;
        countsByEvent.set(key, (countsByEvent.get(key) ?? 0) + 1);
    }
    const duplicateWebhooks = [...countsByEvent].filter(([, n]) => n > 1);
    const absent = [];
    for (const record of records)
        if (record.id)
            for (const path of ['fast', 'slow'])
                if (!countsByEvent.has(`/${path}/${record.account}:${record.id}:request.completed`))
                    absent.push({ id: record.id, path });
    const missingMail = records.filter(r => !mail.some(m => m.to.email === r.email && m.text.includes('/sign/')) || !mail.some(m => m.to.email === r.email && !m.text.includes('/sign/'))).map(r => r.email);
    const peak = Math.max(0, ...samples.map(s => s.peakRss ?? s.rss));
    const cgroupPeak = loadLimit?.isolated ? Math.max(0, ...samples.map(s => s.cgroupPeak ?? 0)) : null;
    const doubledRequests = records.filter(r => r.ids?.size > 1).map(r => ({ email: r.email, ids: [...r.ids] }));
    const report = {
        accounts: accounts.length,
        uploads: accounts.filter(a => a.upload).length,
        uploadSizesMiB: accounts.map(a => ({account:a.index,size:a.uploadBytes/MiB,accepted:Boolean(a.upload)})),
        people: records.length,
        signed: records.filter(r => r.signed).length,
        completed: counts.completed,
        slowReaders: records.filter(r => r.slow).length,
        status: counts,
        calls: kind,
        server500: hundreds,
        gatewayErrors,
        viaProxy,
        wrongEnd: wrong,
        doubledRequests,
        duplicateMail,
        doubledMailRecipients,
        mailDeliveries: mail.length,
        missingMail,
        duplicateWebhooks,
        missingWebhooks: absent,
        webhookDeliveries: received.length,
        pendingJobs,
        serviceExit: exit,
        serviceDiagnostics: [...diagnostics],
        connections: {peak:Math.max(0,...dbSamples),last:dbSamples.at(-1)},
        memoryMiB: {
            limit: 1024,
            peakRss: samples.length?peak/MiB:null,
            cgroupPeak: cgroupPeak===null?null:cgroupPeak/MiB,
            mode: loadLimit?.isolated?'kernel cgroup':process.env.LOAD_ALLOW_RSS_WATCHDOG==='1'?'RSS watchdog':'unavailable',
            kernelLimitMiB: loadLimit?.kernelLimit/MiB,
            first: samples.length?samples[0].rss/MiB:null,
            last: samples.length?samples.at(-1).rss/MiB:null,
            dropFromPeak: samples.length?(peak-samples.at(-1).rss)/MiB:null,
        },
        errors: failures,
    };
    console.log(JSON.stringify(report, null, 2));
    return hundreds.length || gatewayErrors.length || wrong.length || doubledRequests.length || pendingJobs.some(job=>job.count>0) || duplicateMail || doubledMailRecipients.length || missingMail.length || duplicateWebhooks.length || absent.length || failures.length || peak > memoryLimit || cgroupPeak > memoryLimit || !samples.length || exit !== undefined;
}
function proxyCompose(...args) {
    return run('docker', ['compose', '--project-name', container, '-f', resolve(root,'compose.production.example.yaml'),
        '-f', resolve(root,'.github/ci/load-proxy.override.yaml'), ...args], { cwd: root, env: proxyEnvironment });
}
try {
    await admin.connect();
    await admin.query(`CREATE ROLE ${role} LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD '${password}'`);
    roleCreated = true;
    await admin.query(`CREATE DATABASE ${database}`);
    dbCreated = true;
    servicePort = viaProxy ? 3000 : await port();
    let receiverPort;
    do receiverPort = await port(); while (receiverPort === servicePort);
    receiver = createServer(async (req, res) => {
      const start=performance.now();
      const kind=req.url==='/mail'?'mail':req.url?.startsWith('/slow/')?'webhook-slow':'webhook-fast';
      const stats=metric(kind);
      res.once('finish',()=>{stats.times.push(performance.now()-start);stats.headers.push(performance.now()-start);stats.status[res.statusCode]=(stats.status[res.statusCode]??0)+1;});
      try {
        const chunks = [];
        for await (const chunk of req)
            chunks.push(chunk);
        const raw = Buffer.concat(chunks);
        if (req.url === '/mail')
            mail.push(JSON.parse(raw.toString()));
        else if (secrets.has(req.url)) {
            const event = verifyWebhook({ secret: secrets.get(req.url), headers: req.headers, rawBody: raw.toString() });
            if (req.url.startsWith('/slow/'))
                await delay(4000);
            received.push({ path: req.url, event });
        }
        else
            throw Error('Unexpected receiver path');
        res.writeHead(204).end();
    }
    catch (error) {
        note('receiver', error.message);
        res.writeHead(400).end();
    } });
    await new Promise(r => receiver.listen(receiverPort, '127.0.0.1', r));
    const env = {
        DATABASE_URL: serviceUrl.toString(),
        ADMIN_DATABASE_URL: adminUrl.toString(),
        BASE_URL: viaProxy ? `https://localhost:${proxyPort}` : `http://127.0.0.1:${servicePort}`,
        TRUST_PROXY: viaProxy ? '1' : 'false',
        PORT: String(servicePort),
        LINK_KEY: randomBytes(32).toString('base64'),
        WEBHOOK_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
        PROOF_SIGNING_KEY: randomBytes(32).toString('base64'),
        PROOF_RETIRED_PUBLIC_KEYS: '',
        ACCOUNT_EMAILS_PER_DAY: '1000',
        SMTP_HOST: 'localhost',
        SMTP_FROM: 'sender@example.com',
        LOAD_RECEIVER: `http://127.0.0.1:${receiverPort}`,
        LOAD_ALLOW_RSS_WATCHDOG: process.env.LOAD_ALLOW_RSS_WATCHDOG??'0',
    };
    await cli(['migrate'], env);
    // Prepare test accounts using the public operator CLI before measuring the service.
    for (let index = 0; index < 20; index++) {
        const id = await cli(['create-account', 'Load account ' + index], env);
        const key = JSON.parse(await cli(['create-key', id, 'Load key', 'documents:write,documents:read,requests:write,requests:read,webhooks:manage'], env)).plaintext;
        accounts.push({ index, id, key, ip: `127.0.1.${index + 1}` });
        for (let n = 0; n < 10; n++) {
            const email = `signer-${index}-${n}@example.com`;
            expected.set(email, { email, account: index, needsSlow: index < 15 && n < 2 });
        }
    }
    const mounts = [[resolve(root, 'dist'), '/app/dist'], [resolve(root, 'package.json'), '/app/package.json'], [await realpath(resolve(root, 'node_modules')), '/app/node_modules'], [await realpath(process.execPath), '/load-node'], [resolve(source, 'load-service.mjs'), '/app/load-service.mjs']].flatMap(([a, b]) => ['-v', `${a}:${b}:ro`]);
    const childEnv = { ...env };
    delete childEnv.ADMIN_DATABASE_URL;
    child = spawn('docker', ['run', '--name', container, '--network', 'host', '--memory=1g', '--memory-swap=1g', ...mounts, ...Object.keys(childEnv).flatMap(k => ['-e', k]), '--entrypoint', '/load-node', 'postgres:16-trixie', '/app/load-service.mjs'], { env: { ...process.env, ...childEnv }, stdio: ['ignore', 'pipe', 'pipe'] });
    child.once('exit', (code, signal) => { exit = { code, signal }; if (Date.now() < deadline)
        abort.abort(); });
    createInterface({ input: child.stdout }).on('line', line => {
        try {
            const parsed = JSON.parse(line);
            if (parsed.loadLimit)
                loadLimit = parsed.loadLimit;
            if (parsed.loadMemory)
                samples.push(parsed.loadMemory);
            if (['warn', 'error'].includes(parsed.level)) {
                const key = JSON.stringify({ message: parsed.message, kind: parsed.kind, code: parsed.code, errorCode: parsed.errorCode, errorClass: parsed.errorClass, stack: parsed.stack });
                diagnostics.set(key, (diagnostics.get(key) ?? 0) + 1);
            }
        }
        catch { }
    });
    child.stderr.on('data', () => { });
    if (viaProxy) {
        proxyEnvironment = { ...process.env, ...env, SMTP_USER: 'trial', SMTP_PASSWORD: randomBytes(24).toString('hex') };
        proxyStarted = true;
        await proxyCompose('up', '-d', '--no-deps', 'proxy');
        for (let attempt = 0; attempt < 60; attempt++) {
            try {
                const { stdout } = await proxyCompose('exec', '-T', 'proxy', 'cat', '/data/caddy/pki/authorities/local/root.crt');
                if (stdout.includes('BEGIN CERTIFICATE')) { proxyCertificate = stdout; break; }
            } catch { }
            await delay(1000);
        }
        if (!proxyCertificate) throw new Error('Production proxy did not provide its local CA certificate');
    }
    await ready();
    deadline = Date.now() + 60000;
    for (const account of accounts)
        for (const path of ['fast', 'slow']) {
            const target = `/${path}/${account.index}`;
            const result = json(ok(await call('webhook-setup', '/v1/webhook-endpoints', { method: 'POST', ip: account.ip, headers: auth(account, jsonHeaders), body: body({ url: 'https://example.com' + target, events: ['request.completed'] }) }), 201));
            secrets.set(target, result.secret);
        }
    deadline = Date.now() + duration;
    console.log('Load started: 20 accounts, 200 signers, 30 slow readers, 40 webhook endpoints.');
    const sizeMiB = [0.05, 0.1, 0.2, 0.3, 0.5, 0.6, 0.8, 1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 12, 19, 19.9];
    const work = Promise.all(accounts.map((a, i) => accountWork(a, Math.floor(sizeMiB[i] * MiB))));
    const noise = viaProxy ? Promise.resolve() : rude();
    const monitor = (async () => { while (Date.now() < deadline && !abort.signal.aborted) {
        await poll();
        await delay(2000);
    } })();
    await countConnections();
    const connectionTimer = setInterval(() => void countConnections(), 2000);
    const remainder = Math.max(0, deadline - Date.now());
    await Promise.race([delay(remainder), new Promise(r => abort.signal.addEventListener('abort', r, { once: true }))]);
    abort.abort();
    clearInterval(connectionTimer);
    await Promise.allSettled([work, noise, monitor]);
    // Cool down without new admissions. An independent signal permits final status checks.
    await delay(cooldown);
    const finalSignal=AbortSignal.timeout(30_000);
    for (const account of accounts) {
        try {
            const reply = await rawCall('/v1/signature-requests?limit=100', { ip: account.ip, headers: auth(account), signal: AbortSignal.any([finalSignal,AbortSignal.timeout(5000)]) });
            if (reply.status === 200)
                for (const item of json(reply).data) {
                    const record = expected.get(item.signers[0]?.email);
                    if (record) {
                        record.status = item.status;
                        record.signerStatus = item.signers[0]?.status;
                        record.id ??= item.id;
                        record.hashes = item.hashes;
                        record.ids ??= new Set();
                        record.ids.add(item.id);
                    }
                }
        }
        catch { }
    }
    // Independently count final evidence records on every completed request. This catches
    // duplicate signatures or completions even if the public status happens to look right.
    for (const account of accounts) {
        for (const record of expected.values())
            if (!finalSignal.aborted && record.account === account.index && record.status === 'completed' && record.id) {
                try {
                    const response = await rawCall('/v1/signature-requests/' + record.id + '/evidence', { ip: account.ip, headers: auth(account), signal: AbortSignal.any([finalSignal,AbortSignal.timeout(5000)]) });
                    const events = json(ok(response, 200));
                    record.evidenceCount = events.filter(event => event.type === 'signed').length;
                    record.completionCount = events.filter(event => event.type === 'completed').length;
                }
                catch (error) {
                    note('evidence', `${record.email}: ${error.message}`);
                }
            }
    }
    await countConnections();
    const inspection=new pg.Client({connectionString:adminUrl.toString()});
    try{await inspection.connect();pendingJobs=(await inspection.query("SELECT data->>'kind' AS kind,count(*)::int AS count,count(*) FILTER (WHERE failed)::int AS failed FROM esign.jobs GROUP BY 1 ORDER BY 1")).rows;}finally{await inspection.end();}
    if (summary())
        process.exitCode = 1;
}
catch (error) {
    note('trial', error.message);
    summary();
    process.exitCode = 1;
}
finally {
    if (proxyStarted) {
        try { await proxyCompose('down', '--volumes'); }
        catch { console.error('Could not stop the production proxy'); process.exitCode = 1; }
    }
    if (child) {
        try {
            await run('docker', ['stop', '-t', '10', container]);
            const state=JSON.parse((await run('docker',['inspect','--format','{{json .State}}',container])).stdout);
            if(state.OOMKilled||state.ExitCode!==0){
                console.error('Load container ended unsuccessfully',JSON.stringify({oom:state.OOMKilled,exitCode:state.ExitCode}));
                process.exitCode=1;
            }
            console.log('Highest observed memory MiB',JSON.stringify({rss:samples.length?Math.max(0,...samples.map(s=>s.peakRss??s.rss))/MiB:null,cgroup:loadLimit?.isolated&&samples.length?Math.max(0,...samples.map(s=>s.cgroupPeak??0))/MiB:null}));
        } catch(error) {
            console.error('Could not verify load container exit');
            process.exitCode=1;
        } finally { await run('docker', ['rm', '-f', container]).catch(() => { }); }
    }
    if (receiver) {
        receiver.closeAllConnections();
        await new Promise(r => receiver.close(r));
    }
    if (dbCreated)
        await admin.query(`DROP DATABASE ${database} WITH (FORCE)`).catch(() => { });
    if (roleCreated)
        await admin.query(`DROP ROLE ${role}`).catch(() => { });
    await admin.end().catch(() => { });
}
