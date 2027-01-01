import { lookup } from 'node:dns/promises';
import { request } from 'node:https';
import { BlockList, isIP } from 'node:net';
import { checkServerIdentity } from 'node:tls';
import { EsignError } from '../contract/index.js';

export const DNS_TIMEOUT_MS = 4000;
export const DELIVERY_NETWORK_TIMEOUT_MS = 10000;
const CONNECT_TIMEOUT_MS = 2000;
const TLS_TIMEOUT_MS = 2000;
const PREPARE_TIMEOUT_MS = 5000;
const SEND_TIMEOUT_MS = 3000;

export interface Address {
  address: string;
  family: number;
}
export type Resolver = (hostname: string) => Promise<Address[]>;
export type PrepareRequest = (send: (headers: Record<string, string>) => void) => Promise<boolean>;

interface TransportInput {
  url: URL;
  address: Address;
  headers: Record<string, string>;
  body: Buffer;
  signal: AbortSignal;
  prepare?: PrepareRequest;
}
export type Transport = (input: TransportInput) => Promise<number>;

/** The connection failed before any HTTP request could be sent. */
export class ConnectionFailure extends Error {}

// IANA IPv4 and IPv6 Special-Purpose Address Registries. Reject special-use
// ranges conservatively, including transition prefixes and their exceptions.
// Also exclude the public-form cloud platform virtual address.
const blocked = new BlockList();
for (const [address, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10],
  ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['168.63.129.16', 32], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24],
  ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 3], ['192.31.196.0', 24],
  ['192.52.193.0', 24], ['192.175.48.0', 24],
] as const) blocked.addSubnet(address, bits, 'ipv4');
for (const [address, bits] of [
  ['2001::', 23], ['2001:db8::', 32], ['2002::', 16],
  ['3fff::', 20], ['2620:4f:8000::', 48],
] as const) blocked.addSubnet(address, bits, 'ipv6');
const globalV6 = new BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');

export function isPublicAddress({ address, family }: Address): boolean {
  if (address.includes('%') || isIP(address) !== family) return false;
  if (family === 4) return !blocked.check(address, 'ipv4');
  return family === 6 && globalV6.check(address, 'ipv6') && !blocked.check(address, 'ipv6');
}

export const defaultResolver: Resolver = hostname => lookup(hostname, { all: true, verbatim: true });

function hostnameOf(url: URL): string {
  return url.hostname.replace(/^\[|\]$/g, '');
}

export async function resolveTarget(raw: string, resolver: Resolver): Promise<{ url: URL; addresses: Address[] }> {
  try {
    const url = new URL(raw);
    const authority = /^https:\/\/([^/?#]+)/i.exec(raw)?.[1];
    if (!authority || /[@%\\\s]/.test(authority) || url.protocol !== 'https:' ||
        url.port || url.username || url.password || url.hash) throw new Error();
    const hostname = hostnameOf(url);
    const family = isIP(hostname);
    if (family === 4 && authority.replace(/:443$/, '') !== hostname) throw new Error();
    let addresses: Address[];
    try {
      addresses = family ? [{ address: hostname, family }] : await resolver(hostname);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | null)?.code;
      if (code === 'ENOTFOUND' || code === 'ENODATA') throw new EsignError('webhook_url_not_allowed');
      throw new EsignError('unavailable');
    }
    if (!addresses.length || addresses.some(address => !isPublicAddress(address))) throw new Error();
    return { url, addresses: addresses.map(({ address, family }) => ({ address, family })) };
  } catch (error) {
    if (error instanceof EsignError) throw error;
    throw new EsignError('webhook_url_not_allowed');
  }
}

export function withinDeadline<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(new EsignError('unavailable'));
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

export async function deliverToAddresses(
  transport: Transport,
  input: Omit<TransportInput, 'address'>,
  addresses: readonly Address[],
): Promise<number> {
  for (const address of addresses) {
    input.signal.throwIfAborted();
    try {
      return await withinDeadline(transport({ ...input, address }), input.signal);
    } catch (error) {
      if (!(error instanceof ConnectionFailure)) throw error;
    }
  }
  throw new ConnectionFailure();
}

export const defaultTransport: Transport = ({ url, address, headers, body, signal: parentSignal, prepare }) =>
  new Promise((resolve, reject) => {
    // The caller's earlier network deadline includes DNS and prior connection attempts.
    // A standalone transport call still has a ten-second upper bound.
    const signal = AbortSignal.any([parentSignal, AbortSignal.timeout(DELIVERY_NETWORK_TIMEOUT_MS)]);
    signal.throwIfAborted();
    const hostname = hostnameOf(url);
    let timer: NodeJS.Timeout | undefined;
    let connected = false;
    let sent = false;
    let finished = false;
    const success = (status: number) => {
      finished = true;
      clearTimeout(timer);
      resolve(status);
    };
    const failure = (error: unknown) => {
      finished = true;
      clearTimeout(timer);
      reject(error);
    };
    const req = request({
      hostname: address.address,
      port: 443,
      method: 'POST',
      path: url.pathname + url.search,
      headers: { ...headers, host: url.host },
      agent: false,
      signal,
      rejectUnauthorized: true,
      maxHeaderSize: 16 * 1024,
      servername: isIP(hostname) ? '' : hostname,
      checkServerIdentity: (_host, certificate) => checkServerIdentity(hostname, certificate),
    }, res => {
      // The final status is all we need; never wait for or retain a response body.
      res.on('error', failure);
      success(res.statusCode ?? 0);
      res.destroy();
    });

    function deadline(ms: number, error: Error) {
      clearTimeout(timer);
      if (!finished) timer = setTimeout(() => req.destroy(error), ms);
    }

    deadline(CONNECT_TIMEOUT_MS, new ConnectionFailure());
    req.on('socket', socket => {
      socket.once('connect', () => {
        connected = true;
        deadline(TLS_TIMEOUT_MS, new ConnectionFailure());
      });
      socket.once('secureConnect', () => {
        clearTimeout(timer);
        if (req.destroyed || signal.aborted) return;
        // Do not enqueue HTTP bytes until TLS has authenticated the receiver.
        const send = (preparedHeaders: Record<string, string>) => {
          if (req.destroyed || signal.aborted) return;
          for (const [name, value] of Object.entries(preparedHeaders)) req.setHeader(name, value);
          sent = true;
          deadline(SEND_TIMEOUT_MS, new Error('Webhook send timed out.'));
          req.end(body);
        };
        if (!prepare) {
          send(headers);
          return;
        }
        deadline(PREPARE_TIMEOUT_MS, new Error('Webhook preparation timed out.'));
        void prepare(send).then(ready => {
          if (!ready) {
            success(204);
            req.destroy();
          }
        }, error => {
          failure(error);
          req.destroy();
        });
      });
    });
    req.once('finish', () => {
      if (sent) clearTimeout(timer); // Final response has the remaining overall network budget.
    });
    req.on('error', error => {
      if (!sent && !connected && !signal.aborted) failure(new ConnectionFailure());
      else failure(error);
    });
    req.once('close', () => {
      if (!finished) failure(new Error('Webhook connection closed.'));
    });
  });
