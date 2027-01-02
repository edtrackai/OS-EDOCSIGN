import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import ts from 'typescript';
import { EsignError } from '../contract/index.js';
import { createLogger } from '../config/logger.js';

function productionFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const path = join(directory, entry.name);
    if (entry.isDirectory() && entry.name !== '__tests__') return productionFiles(path);
    return entry.isFile() && path.endsWith('.ts') && !path.endsWith('.test.ts') ? [path] : [];
  });
}

it('every production logger call has a recognised short label and retained fields', () => {
  const files = productionFiles('src');
  const program = ts.createProgram(files, { noResolve: true, noLib: true, skipLibCheck: true });
  const checker = program.getTypeChecker();
  const labels: string[] = [];
  const fields = new Set<string>();
  for (const file of files) {
    const source = program.getSourceFile(file)!;
    function visit(node: ts.Node) {
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) &&
        ['info', 'warn', 'error'].includes(node.expression.name.text) &&
        /^(logger|createLogger\()/.test(node.expression.expression.getText(source))) {
        function collect(label: ts.Expression) {
          if (ts.isStringLiteral(label)) labels.push(label.text);
          else if (ts.isConditionalExpression(label)) { collect(label.whenTrue); collect(label.whenFalse); }
          else throw new Error('Expected a static logger label in ' + file);
        }
        collect(node.arguments[0]!);
        const argument = node.arguments[1];
        if (argument) {
          const type = checker.getTypeAtLocation(argument);
          const properties = checker.getPropertiesOfType(type);
          // Shutdown diagnostics receive operation fields dynamically from the HTTP and worker drain callbacks.
          if (file === 'src/server.ts' && node.arguments[0]?.getText(source) === "'shutdown_drain_timeout'" && !properties.length) {
            for (const field of ['kind', 'method', 'route', 'jobId', 'requestId', 'attempt']) fields.add(field);
          } else {
            expect(properties.length, 'Unresolved logger fields in ' + file).toBeGreaterThan(0);
            for (const property of properties) fields.add(property.name);
          }
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
  expect(labels.length).toBeGreaterThan(10);
  for (const field of ['jobId', 'requestId', 'kind', 'code', 'error']) expect(fields.has(field)).toBe(true);
  const lines: string[] = [];
  const logger = createLogger(line => lines.push(line));
  for (const label of labels) {
    logger.info(label);
    expect(JSON.parse(lines.at(-1)!).message).toBe(label);
  }
  const samples: Record<string, unknown> = {
    attempt: 1, status: 503, durationMs: 20, count: 1, port: 3000, purpose: '1.3.6.1.5.5.7.3.2',
    code: 'unavailable', kind: 'invite_signer', reason: 'delivery_failed',
    route: '/healthz', method: 'GET', error: new EsignError('unavailable'),
  };
  for (const field of fields) {
    const sample = field.endsWith('Id') ? 'req_' + 'a'.repeat(26) : samples[field];
    expect(sample, 'Unrecognised logger field ' + field).toBeDefined();
    logger.info('field_test', { [field]: sample });
    const output = JSON.parse(lines.at(-1)!);
    if (field === 'error') expect(output).toMatchObject({ code: 'unavailable', errorClass: 'EsignError' });
    else expect(output[field], 'Dropped logger field ' + field).toBe(sample);
  }
});
