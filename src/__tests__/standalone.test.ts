/**
 * The service must run on its own. This test fails when any file reaches outside
 * the repository, or uses a package that package.json does not declare.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SKIP = new Set(['node_modules', 'dist', 'coverage']);
const CODE = /\.(ts|tsx|mts|cts|js|mjs|cjs)$/;
/** This file alone is skipped: its samples below are imports that must be refused. */
const THIS_FILE = fileURLToPath(import.meta.url);

const manifest = JSON.parse(readFileSync(path.join(packageRoot, 'package.json'), 'utf8')) as {
  name: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
};
const declared = new Set([
  manifest.name,
  ...Object.keys(manifest.dependencies ?? {}),
  ...Object.keys(manifest.devDependencies ?? {}),
]);
const builtins = new Set(builtinModules);

/** Static imports, re-exports, side-effect imports, dynamic imports and require calls. */
export function importedSpecifiers(source: string): string[] {
  const patterns = [
    /\b(?:import|export)\s+(?:type\s+)?(?:[\w*\s{},$]+?\s+from\s+)?['"]([^'"\n]+)['"]/g,
    /\b(?:import|require|require\.resolve)\s*\(\s*['"`]([^'"`\n]+)['"`]/g,
  ];
  return patterns.flatMap((pattern) => [...source.matchAll(pattern)].map((match) => match[1] as string));
}

export function violation(file: string, specifier: string): string | null {
  if (specifier.startsWith('.') || path.isAbsolute(specifier)) {
    const relative = path.relative(packageRoot, path.resolve(path.dirname(file), specifier));
    return relative.startsWith('..') || path.isAbsolute(relative) ? 'reaches outside the package' : null;
  }
  if (specifier.startsWith('node:') || builtins.has(specifier.split('/')[0] as string)) return null;
  const parts = specifier.split('/');
  const name = specifier.startsWith('@') ? parts.slice(0, 2).join('/') : (parts[0] as string);
  return declared.has(name) ? null : 'is not declared in package.json';
}

function codeFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    if (SKIP.has(entry.name)) return [];
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) return codeFiles(full);
    return CODE.test(entry.name) && path.resolve(full) !== path.resolve(THIS_FILE) ? [full] : [];
  });
}

describe('the service stands alone', () => {
  it('imports only its own files and its declared packages', () => {
    const files = codeFiles(packageRoot);
    expect(files.length).toBeGreaterThan(3);
    const problems = files.flatMap((file) =>
      importedSpecifiers(readFileSync(file, 'utf8')).flatMap((specifier) => {
        const reason = violation(file, specifier);
        return reason ? [`${path.relative(packageRoot, file)}: ${specifier} ${reason}`] : [];
      }),
    );
    expect(problems).toEqual([]);
  });

  it('depends only on published packages', () => {
    const local = Object.entries({ ...manifest.dependencies, ...manifest.devDependencies }).filter(
      ([, version]) => /^(workspace|file|link|git|github|https?)[:+]/.test(version),
    );
    expect(local).toEqual([]);
  });

  it('catches every way of importing', () => {
    const file = path.join(packageRoot, 'src', 'example.ts');
    const undeclared = ['@some-company', 'internal'].join('/');
    const outside = ['..', '..', 'elsewhere', 'x.js'].join('/');
    const samples = [
      `import { a } from '${undeclared}';`,
      `import type { A } from "${undeclared}";`,
      `import '${undeclared}';`,
      `export * from '${outside}';`,
      `const a = await import('${outside}');`,
      `const a = require('${undeclared}');`,
    ];
    for (const sample of samples) {
      const reasons = importedSpecifiers(sample).map((specifier) => violation(file, specifier));
      expect(reasons, sample).toEqual([expect.any(String)]);
    }
    expect(violation(file, './contract/index.js')).toBeNull();
    expect(violation(file, 'node:crypto')).toBeNull();
  });
});
