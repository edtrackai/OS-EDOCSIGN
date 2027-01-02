// The code in docs/connect.md is the code of the example programs, which are tested. This compares them.
// After a change in an example: node connect/tests/guide.mjs --write
import { readFileSync, writeFileSync } from 'node:fs';

const path = 'docs/connect.md', guide = readFileSync(path, 'utf8');
let places = 0;
// <!-- examples/connect/server.mjs: link --> stands before a block, and "guide: link" to "guide: end" around the lines in the program.
const right = guide.replace(/<!-- (\S+): (\S+) -->\n```(\w*)\n[\s\S]*?```/g, (_all, file, name, language) => {
  places++;
  const lines = readFileSync(file, 'utf8').split(/\r?\n/), is = word => lines.findIndex(line => line.trim().replace(/^(\/\/|#) /, '') === 'guide: ' + word);
  const from = is(name), to = lines.findIndex((line, index) => index > from && / guide: end$/.test(line));
  if (from < 0 || to < 0) throw new Error(`${file} has no lines "guide: ${name}" and "guide: end"`);
  const code = lines.slice(from + 1, to), indent = Math.min(...code.filter(Boolean).map(line => line.search(/\S/)));
  return `<!-- ${file}: ${name} -->\n\`\`\`${language}\n${code.map(line => line.slice(indent)).join('\n')}\n\`\`\``;
});
if (!places) throw new Error('The guide shows no code of the example programs');
if (process.argv.includes('--write')) writeFileSync(path, right);
else if (right !== guide) { console.error('docs/connect.md shows older code than the example programs. Run: node connect/tests/guide.mjs --write'); process.exit(1); }
// The statement that somebody confirms has a version, and the guide names it.
const { version } = /SENDER_CONFIRMATION = \{\s*version: '(?<version>[^']+)'/.exec(readFileSync('src/contract/model.ts', 'utf8')).groups;
for (const file of [path, 'connect/cases.json']) for (const [, named] of readFileSync(file, 'utf8').matchAll(/"?version"?\s*(?:=>|:)\s*['"](\d{4}-[^'"]+)/g))
  if (named !== version) { console.error(`${file} names version ${named} of the sender confirmation, not ${version}`); process.exit(1); }
console.log(`The guide shows the code as it is, in ${places} places`);
