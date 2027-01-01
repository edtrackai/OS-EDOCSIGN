// Runs only inside the load trial's disposable, memory-limited container.
import { readFileSync } from 'node:fs';
import { startService } from './dist/index.js';
import { readConfig } from './dist/config/index.js';
const receiver = new URL(process.env.LOAD_RECEIVER);
if (receiver.hostname !== '127.0.0.1' || receiver.protocol !== 'http:')
    throw new Error('Load receiver must be local');
async function post(path, body, headers, signal) {
    const response = await fetch(new URL(path, receiver), { method: 'POST', headers, body, signal });
    await response.arrayBuffer();
    return response.status;
}
const limit = 1024 * 1024 * 1024;
const cgroup = field => Number(readFileSync('/sys/fs/cgroup/memory.' + field, 'utf8'));
const kernelLimit = cgroup('max');
const isolated = Number.isFinite(kernelLimit) && kernelLimit <= limit;
if (!isolated && process.env.LOAD_ALLOW_RSS_WATCHDOG !== '1') {
    console.log(JSON.stringify({ loadLimit: { isolated: false, kernelLimit } }));
    throw new Error('A dedicated 1 GiB memory cgroup is required');
}
console.log(JSON.stringify({ loadLimit: { isolated, kernelLimit } }));
const service = await startService(readConfig(), {
    mailer: {
        async send(message) {
            if (await post('/mail', JSON.stringify(message), { 'content-type': 'application/json' }) !== 204)
                throw new Error('Test mailbox refused delivery');
        },
    },
    webhook: {
        resolver: async () => [{ address: '93.184.216.34', family: 4 }],
        async transport({ url, headers, body, signal }) {
            if (url.origin !== 'https://example.com' || !/^\/(fast|slow)\/\d+$/.test(url.pathname))
                throw new Error('Unexpected test webhook target');
            return post(url.pathname, body, headers, signal);
        },
    },
});
function memory() {
    const { rss, heapUsed, arrayBuffers } = process.memoryUsage();
    // The container has one service process, including its worker threads.
    console.log(JSON.stringify({ loadMemory: { rss, peakRss: process.resourceUsage().maxRSS * 1024, heapUsed, arrayBuffers,
            ...(isolated ? { cgroup: cgroup('current'), cgroupPeak: cgroup('peak') } : {}) } }));
}
memory();
const timer = setInterval(memory, 1000);
const watchdog = setInterval(() => {
    // This fallback is explicitly opt-in. It is not a hard kernel cap.
    if (process.resourceUsage().maxRSS * 1024 > limit) {
        memory();
        process.exit(2);
    }
}, 100);
async function stop() { clearInterval(timer); clearInterval(watchdog); await service.close(); memory(); }
process.once('SIGTERM', () => void stop());
process.once('SIGINT', () => void stop());
