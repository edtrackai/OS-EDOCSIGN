import { readdir, mkdir, copyFile } from 'node:fs/promises';
import { join } from 'node:path';

async function copy(source, target) {
  for (const entry of await readdir(source, { withFileTypes: true })) {
    if (entry.name === '__tests__') continue;
    const input = join(source, entry.name);
    const output = join(target, entry.name);
    if (entry.isDirectory()) await copy(input, output);
    else if (entry.isFile() && !/\.(?:ts|tsx|mts|cts)$/.test(entry.name)) {
      await mkdir(target, { recursive: true });
      await copyFile(input, output);
    }
  }
}
await copy('src', 'dist');
