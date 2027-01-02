import { expect, it } from 'vitest';
import { databaseUrl } from '../store/__tests__/database.js';
import { bombard, hostileService } from './hostile-fixture.js';

const seed=Number(process.env.HOSTILE_SEED??2);
const count=Number(process.env.HOSTILE_COUNT??240);
if(!Number.isSafeInteger(seed)||!Number.isSafeInteger(count)||count<1||count>3000)throw new Error('Invalid generated test seed or count');

it.skipIf(!databaseUrl)('answers every generated api request as documented and keeps working', async () => {
  console.log('Generated requests', JSON.stringify({seed,count,kind:'api'}));
  // Most runs use the key of a whole product, the others a key of one account.
  const service = await hostileService(seed%4===3);
  try {
    await bombard(service, 'api', seed, count);
    await service.stillWorks();
    expect(service.f.logs.filter(line => line.includes('unexpected_http_error'))).toEqual([]);
  } finally { await service.close(); }
}, count>240?480_000:55_000);
