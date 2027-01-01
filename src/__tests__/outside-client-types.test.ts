import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import ts from 'typescript';
import { createClient } from '../../examples/outside-client/client.mjs';

it('declares every method returned by the outside client', () => {
  const file = 'examples/outside-client/client.d.mts';
  const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  const declaration = source.statements.find((statement): statement is ts.FunctionDeclaration =>
    ts.isFunctionDeclaration(statement) && statement.name?.text === 'createClient');
  if (!declaration?.type || !ts.isTypeLiteralNode(declaration.type)) throw new Error('Expected a client declaration');
  const names = declaration.type.members.map(member => {
    if (!member.name || !ts.isIdentifier(member.name)) throw new Error('Expected a named client member');
    return member.name.text;
  });
  const returned = createClient({ baseUrl: 'https://example.com', apiKey: 'test' });
  expect(names.sort()).toEqual(Object.keys(returned).sort());
});
