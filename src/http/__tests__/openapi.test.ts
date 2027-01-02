import { expect, test } from 'vitest';
import { API_ROUTES, LINK_ROUTES, SYSTEM_ROUTES } from '../../contract/index.js';
import { fixture } from './fixture.js';

test('OpenAPI operations describe every contract route', async () => {
  const f = await fixture();
  try {
    const document = await (await f.call(SYSTEM_ROUTES.openapi)).json();
    expect(document.openapi).toBe('3.1.0');
    expect(document.info.title).toBe('OS-EDOCSIGN');
    expect(document.components.securitySchemes.apiKey).toMatchObject({ type: 'http', scheme: 'bearer' });
    for (const [name, route] of Object.entries({ ...API_ROUTES, ...LINK_ROUTES })) {
      const operation = document.paths[route.path.replace(/:(\w+)/g, '{$1}')][route.method.toLowerCase()];
      expect(operation.operationId).toBe(name);
      expect(operation.responses[route.status].description).toBeTruthy();
      const params = [...route.path.matchAll(/:(\w+)/g)].map(match => match[1]);
      expect(operation.parameters.filter((parameter: { in: string }) => parameter.in === 'path')
        .map((parameter: { name: string; required: boolean }) => {
          expect(parameter.required).toBe(true);
          return parameter.name;
        })).toEqual(params);
      if ('scope' in route) expect(operation['x-required-scope']).toBe(route.scope);
    }
    for (const route of [API_ROUTES.uploadDocument, API_ROUTES.readFile, LINK_ROUTES.readSigningDocument, LINK_ROUTES.readPlacementDocument]) {
      const operation = document.paths[route.path.replace(/:(\w+)/g, '{$1}')][route.method.toLowerCase()];
      for (const status of [429, 503]) expect(operation.responses[status].headers['Retry-After'].schema.type).toBe('integer');
    }
    const release = document.paths[LINK_ROUTES.readSigningDocument.path.replace(/:(\w+)/g, '{$1}')].get.description;
    expect(release).toContain('immediately before yielding the last piece');
    expect(release).toContain('does not establish receipt or reading');
    const proof = document.paths[API_ROUTES.readFile.path.replace(/:(\w+)/g, '{$1}')].get.responses[200].content['application/json'].schema.description;
    expect(proof).toContain('completion time recorded by the service');
    expect(proof).toContain('does not show when or whether the files were sent to anyone');
    for (const [name, path] of Object.entries(SYSTEM_ROUTES)) {
      expect(document.paths[path].get.operationId).toBe(name);
      expect(document.paths[path].get.responses[200]).toBeDefined();
    }
  } finally { await f.close(); }
});
