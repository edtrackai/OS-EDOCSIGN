import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('names the same version in package.json, in the download of the README and on top of the changelog', () => {
  const { version } = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };
  const downloads = [...readFileSync('README.md', 'utf8').matchAll(/\/archive\/refs\/tags\/v([0-9.]+)\.tar\.gz/g)].map(match => match[1]);
  expect(downloads).toEqual([version]);
  expect(readFileSync('CHANGELOG.md', 'utf8').match(/^## (.+)$/m)?.[1]).toBe(version);
});
