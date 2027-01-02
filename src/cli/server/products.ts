import { z } from 'zod';
import type pg from 'pg';
import { ApiScopeSchema, type ApiScope } from '../../contract/index.js';
import { createApiKeyService } from '../../keys/index.js';
import { realClock, realIds } from '../../lifecycle/index.js';
import { createPostgresStore } from '../../store/index.js';
import { CommandError } from '../index.js';
import { printable, serviceAddress, withAdmin } from './database.js';

/** What docs/connect.md needs: the screens, the button with a PDF of the product, and the results. */
export const PRODUCT_SCOPES: readonly ApiScope[] = ['accounts:manage', 'sessions:create', 'documents:write', 'requests:read', 'webhooks:manage'];

interface Key { id: string; label: string; scopes: string[]; createdAt: string; revokedAt: string | null; expiresAt: string | null }
interface Product { id: string; name: string; customers: number; people: number; keys: Key[] }

/** Accounts that were made for the customers of a product are not products. */
async function readProducts(client: pg.Client): Promise<Product[]> {
  const result = await client.query<Product>(`SELECT a.id,a.data->>'name' AS name,(SELECT count(*)::int FROM esign.customers c WHERE c.account_id=a.id) AS customers,
      (SELECT count(*)::int FROM esign.members m WHERE m.account_id=a.id) AS people,
      coalesce((SELECT jsonb_agg(k.data-'keyHash' ORDER BY k.data->>'createdAt',k.id) FROM esign.keys k WHERE k.account_id=a.id),'[]') AS keys
    FROM esign.accounts a WHERE NOT EXISTS(SELECT 1 FROM esign.customers c WHERE c.data->>'customerId'=a.id) ORDER BY a.data->>'createdAt',a.id`);
  return result.rows;
}

const same = (left: string, right: string) => left.trim().toLowerCase() === right.trim().toLowerCase();

function parseScopes(text: string): ApiScope[] {
  const scopes = z.array(ApiScopeSchema).min(1).safeParse(text.split(','));
  if (!scopes.success) throw new CommandError(`Unknown API scope. Allowed scopes: ${ApiScopeSchema.options.join(', ')}`);
  return [...new Set(scopes.data)];
}

/** One at a time, so that the same name cannot be used twice at the same moment. */
async function change<T>(work: (products: Product[], keys: ReturnType<typeof createApiKeyService>) => Promise<T>): Promise<T> {
  return withAdmin(async client => {
    await client.query('SELECT pg_advisory_lock(824601,2)');
    const store = await createPostgresStore(serviceAddress());
    try { return await work(await readProducts(client), createApiKeyService({ store, clock: realClock, ids: realIds })); }
    finally { await store.close(); }
  });
}

export async function makeProduct(name: string, scopes?: string) {
  const wanted = scopes === undefined ? [...PRODUCT_SCOPES] : parseScopes(scopes);
  const label = z.string().trim().min(1).max(200).regex(/^\P{Cc}+$/u).safeParse(name);
  if (!label.success) throw new CommandError('The name must have 1 to 200 characters');
  return change(async (products, keys) => {
    // A second account would be empty: the product would lose all its customers.
    if (products.some(product => same(product.name, label.data))) throw new CommandError(`There is a product with this name already. For another key use: new-key "${printable(label.data)}"`);
    const account = await keys.createAccount(label.data);
    return { account: account.id, ...await keys.createKey({ accountId: account.id, label: label.data + ' key', scopes: wanted, expiresAt: null }) };
  });
}

/** A new key reaches the same customers. With `replace`, every earlier key of the product ends at once. */
export async function makeKey(name: string, options: { scopes?: string; replace?: boolean } = {}) {
  const chosen = options.scopes === undefined ? undefined : parseScopes(options.scopes);
  return change(async (products, keys) => {
    const found = products.filter(product => product.id === name || same(product.name, name));
    if (!found.length) throw new CommandError('There is no product with this name. See: products');
    if (found.length > 1) throw new CommandError('Several products have this name. Use the id that products shows, which starts with acc_');
    const product = found[0]!;
    const scopes = chosen ?? z.array(ApiScopeSchema).min(1).catch([...PRODUCT_SCOPES]).parse(product.keys.at(-1)?.scopes);
    const key = await keys.createKey({ accountId: product.id, label: product.name.slice(0, 190) + ' key', scopes, expiresAt: null });
    const ended: string[] = [];
    if (options.replace) for (const old of product.keys) if (!old.revokedAt && await keys.revokeKey(product.id, old.id)) ended.push(old.id);
    return { account: product.id, ended, ...key };
  });
}

export function endKey(id: string) {
  return change(async (products, keys) => {
    const product = products.find(item => item.keys.some(key => key.id === id));
    if (!product || !await keys.revokeKey(product.id, id)) throw new CommandError('There is no such key. See: products');
  });
}

export async function describeProducts(now = new Date()): Promise<string[]> {
  // A company whose people sign in here is no product, unless it has a key too.
  const products = (await withAdmin(readProducts)).filter(product => product.keys.length || !product.people);
  if (!products.length) return ['There are no products yet. Make one with: product NAME'];
  return products.flatMap(product => [`${printable(product.name)}  ${product.id}  ${product.customers} ${product.customers === 1 ? 'customer' : 'customers'}`,
    ...product.keys.map(key => `  ${key.id}  made ${key.createdAt.slice(0, 10)}  ${key.revokedAt ? 'REVOKED ' + key.revokedAt.slice(0, 10) :
      key.expiresAt && Date.parse(key.expiresAt) <= now.getTime() ? 'EXPIRED ' + key.expiresAt.slice(0, 10) : key.scopes.join(',')}`)]);
}
