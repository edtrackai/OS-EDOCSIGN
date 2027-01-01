import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('documents all configuration and required Compose variables', () => {
  const example = readFileSync('.env.example', 'utf8');
  const declared = new Set([...example.matchAll(/^([A-Z][A-Z0-9_]*)=/gm)].map(match => match[1]));
  const compose = readFileSync('compose.yaml', 'utf8');
  const config = readFileSync('src/config/index.ts', 'utf8');
  const entrypoint = readFileSync('src/index.ts', 'utf8');
  const required = new Set([
    ...[...compose.matchAll(/\$\{([A-Z][A-Z0-9_]*):\?/g)].map(match => match[1]),
    ...[...config.matchAll(/\b(?:required|address|number|key)\('([A-Z][A-Z0-9_]*)'/g)].map(match => match[1]),
    ...[...config.matchAll(/\benv\.([A-Z][A-Z0-9_]*)/g)].map(match => match[1]),
    ...[...entrypoint.matchAll(/\bprocess\.env\.([A-Z][A-Z0-9_]*)/g)].map(match => match[1]),
  ]);
  expect(declared.has('NODE_TLS_REJECT_UNAUTHORIZED')).toBe(false);
  expect(config).toContain('unset NODE_TLS_REJECT_UNAUTHORIZED');
  required.delete('NODE_TLS_REJECT_UNAUTHORIZED');
  expect(required.size).toBeGreaterThanOrEqual(13);
  expect([...required].filter(name => !declared.has(name))).toEqual([]);
});
