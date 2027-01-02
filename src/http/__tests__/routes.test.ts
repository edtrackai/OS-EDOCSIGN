import { expect, test } from 'vitest';
import { API_ROUTES } from '../../contract/index.js';
import { fixture } from './fixture.js';

test('every API route requires its declared scope before validation', async () => {
  for (const route of Object.values(API_ROUTES)) {
    const f = await fixture([]);
    try {
      const response = await f.call(route.path.replace(/:\w+/g, 'bad'), { method: route.method });
      expect(response.status, route.path).toBe(403);
      const { error } = await response.json();
      expect(error.code).toBe('insufficient_scope');
      // The key is valid, so its owner is told what it lacks.
      expect(error.issues).toEqual([{ path: route.scope, message: expect.stringContaining(`needs the scope ${route.scope}.`) }]);
    } finally { await f.close(); }
    const wrong = await fixture([route.scope === 'documents:read' ? 'documents:write' : 'documents:read']);
    try {
      expect((await wrong.call(route.path.replace(/:\w+/g, 'bad'), { method: route.method })).status).toBe(403);
    } finally { await wrong.close(); }
    const right = await fixture([route.scope]);
    try {
      const response = await right.call(route.path.replace(/:\w+/g, 'bad'), { method: route.method });
      expect(response.status, route.path).not.toBe(403);
      expect(response.status, route.path).not.toBe(404);
      await response.text();
    } finally { await right.close(); }
  }
});
