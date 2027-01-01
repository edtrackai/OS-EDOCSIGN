import { describe, expect, it } from 'vitest';
import { isPublicAddress, resolveTarget, withinDeadline } from '../network.js';

describe('public destinations', () => {
  it.each([
    '0.0.0.0', '10.1.2.3', '100.64.1.1', '127.0.0.1', '169.254.169.254',
    '168.63.129.16', '172.16.0.1', '192.168.1.1', '192.0.0.1', '192.0.2.1', '198.18.1.1',
    '198.51.100.1', '203.0.113.1', '224.1.1.1', '240.0.0.1', '255.255.255.255',
    '::', '::1', '::ffff:8.8.8.8', '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:0:127.0.0.1', '::127.0.0.1', '64:ff9b::a00:1',
    '64:ff9b:1::a00:1', '2002:a00:1::', '2001:0::1', 'fc00::1', 'fe80::1',
    'ff02::1', '2001:db8::1', '3fff::1',
  ])('refuses %s', address => {
    expect(isPublicAddress({ address, family: address.includes(':') ? 6 : 4 })).toBe(false);
  });

  it.each(['8.8.8.8', '2606:4700::1111'])('allows %s', address => {
    expect(isPublicAddress({ address, family: address.includes(':') ? 6 : 4 })).toBe(true);
  });

  it.each([
    'http://example.com', 'https://example.com:444', 'https://user@example.com',
    'https://2130706433', 'https://0x7f000001', 'https://0177.0.0.1',
    'https://127.1', 'https://0x08080808', 'https://%38.8.8.8',
  ])('rejects malformed or forbidden URL %s', async url => {
    await expect(resolveTarget(url, async () => [{ address: '8.8.8.8', family: 4 }]))
      .rejects.toMatchObject({ code: 'webhook_url_not_allowed' });
  });

  it('rejects mixed public and private DNS answers', async () => {
    await expect(resolveTarget('https://example.com', async () => [
      { address: '8.8.8.8', family: 4 }, { address: '::1', family: 6 },
    ])).rejects.toMatchObject({ code: 'webhook_url_not_allowed' });
  });

  it('bounds a stalled operation', async () => {
    const keepAlive = setInterval(() => {}, 100);
    try {
      await expect(withinDeadline(new Promise(() => {}), AbortSignal.timeout(20)))
        .rejects.toMatchObject({ code: 'unavailable' });
    } finally {
      clearInterval(keepAlive);
    }
  });
});

it('reports a temporary DNS failure as unavailable and accepts the same address on retry', async () => {
  const resolver = async () => { throw Object.assign(new Error('Temporary DNS failure'), { code: 'EAI_AGAIN' }); };
  await expect(resolveTarget('https://example.com', resolver)).rejects.toMatchObject({ code: 'unavailable' });
  await expect(resolveTarget('https://example.com', async () => [{ address: '8.8.8.8', family: 4 }]))
    .resolves.toMatchObject({ addresses: [{ address: '8.8.8.8', family: 4 }] });
});
