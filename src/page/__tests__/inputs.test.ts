import { expect, it } from 'vitest';
import { answerLength as counted, InputKindSchema, LIMITS, PlacementInputSchema, type PlacementInput } from '../../contract/index.js';
import { answerLength, asksSomething, boxTypes, closeBoxes, describeAnswer, inputKinds, keyFrom, newAsk, onEveryPage, openBoxes, startSize } from '../client/inputs.js';
import { boxLimit, boxMinimum } from '../client/logic.js';
import { issueMessage, signingIssueLabel } from '../client/form-issues.js';

const at = (page: number, x: number, more = {}) => ({ page, x, y: 300, width: 100, height: 20, ...more });
const placement: PlacementInput = { mode: 'fields', fields: [{ signer: 'a', type: 'signature', page: 1, x: 10, y: 10, width: 120, height: 40 }, { signer: 'a', type: 'initials', page: 1, x: 10, y: 100, width: 60, height: 20 }],
  inputs: [{ signer: 'a', key: 'pets', label: 'Pets', kind: 'text', required: true, size: 11, maxLength: 40, boxes: [at(1, 10), at(2, 10)] },
    { signer: 'b', key: 'pets', label: 'Agreed', kind: 'checkbox', required: false, size: 11, boxes: [at(1, 200, { width: 14, height: 14 })] }] };

it('takes what signers fill in apart into boxes and puts it together again unchanged', () => {
  const { fields, asks } = openBoxes(placement);
  expect(fields.map(box => [box.type, box.signer, box.ask])).toEqual([['signature', 'a', undefined], ['initials', 'a', undefined], ['answer', 'a', 'ask0'], ['answer', 'a', 'ask0'], ['checkbox', 'b', 'ask1']]);
  expect(closeBoxes(fields, asks).placement).toEqual(placement);
  expect(asksSomething(placement)).toBe(true);
  expect(asksSomething({ mode: 'fields', fields: [placement.fields[0]!] })).toBe(false);
  expect(asksSomething({ mode: 'signature_page' })).toBe(false);
  // Without anything to fill in the placement is as it always was.
  expect(closeBoxes(openBoxes({ mode: 'fields', fields: placement.fields }).fields, {}).placement).toEqual({ mode: 'fields', fields: placement.fields });
});
it('finds the box of a refusal, also when boxes of one answer stand apart in the list', () => {
  const { fields, asks } = openBoxes(placement), [sign, initials, first, second, tick] = fields;
  const { at } = closeBoxes([first!, sign!, tick!, second!, initials!], asks);
  expect(['placement.fields.0', 'fields.1.width', 'inputs.0.boxes.1', 'placement.inputs.0.boxes.0.width', 'inputs.1.label', 'signers.0'].map(at))
    .toEqual(['fields.1', 'fields.4.width', 'fields.3', 'fields.0.width', 'fields.2.label', 'signers.0']);
});
it('gives every new question a key of its own for each signer, and keeps the keys that exist', () => {
  const { fields, asks } = openBoxes(placement);
  for (const [ask, signer, label] of [['new1', 'a', ' Pets '], ['new2', 'b', 'Pets'], ['new3', 'a', '宠物'], ['new4', 'a', 'Constructor']] as const) { asks[ask] = { ...newAsk('text'), label }; fields.push({ ...at(1, 300), type: 'answer', signer, ask }); }
  const made = closeBoxes(fields, asks).placement;
  expect(made.mode === 'fields' && made.inputs!.map(input => [input.signer, input.key, input.label])).toEqual([['a', 'pets', 'Pets'], ['b', 'pets', 'Agreed'], ['a', 'pets2', 'Pets'], ['b', 'pets2', 'Pets'], ['a', 'answer1', '宠物'], ['a', 'constructor2', 'Constructor']]);
  expect(keyFrom('x'.repeat(200), 'answer', new Set())).toMatch(/^[a-z0-9_]{1,64}$/);
});
it('starts with boxes that the service takes, for every kind there is', () => {
  expect(Object.keys(inputKinds).sort()).toEqual([...InputKindSchema.options].sort());
  for (const [type] of boxTypes) {
    const kind = type.startsWith('ask:') ? type.slice(4) as 'text' : null, size = startSize(type), name = (kind === null ? type : kind === ('checkbox' as string) ? kind : 'answer') as 'answer';
    expect(size.width).toBeLessThanOrEqual(boxLimit(name).width); expect(size.height).toBeLessThanOrEqual(boxLimit(name).height);
    expect(size.width).toBeGreaterThanOrEqual(boxMinimum(name).width); expect(size.height).toBeGreaterThanOrEqual(boxMinimum(name).height);
    if (kind) expect(PlacementInputSchema.safeParse({ mode: 'fields', fields: [placement.fields[0]], inputs: [{ signer: 'a', key: 'k', ...newAsk(kind), label: 'L', boxes: [{ page: 1, x: 0, y: 300, ...size }] }] }).error?.issues).toBeUndefined();
  }
});
it('copies a box to every page where there is room, and names the others', () => {
  const box = { type: 'initials', signer: 'a', page: 2, x: 500, y: 700, width: 60, height: 20 }, big = { widthPt: 595, heightPt: 842 };
  const pages = [big, big, { widthPt: 595, heightPt: 600 }, big, big];
  const fields = [box, { ...box, signer: 'b', page: 4, x: 550, width: 30 }];
  expect(onEveryPage(box, pages, fields, 200)).toEqual({ added: [{ ...box, page: 1 }, { ...box, page: 5 }], skipped: [3, 4] });
  expect(onEveryPage(box, pages, fields, 3).skipped).toEqual([3, 4, 5]);
});
it('counts an answer as the service does', () => {
  for (const text of ['', ' a ', '王', '😀', 'é', 'e\u0301', '\uFB2C', '\u{1D160}', ' x\n\n'.repeat(3)]) expect(answerLength(text), text).toBe(counted(text));
  expect(LIMITS.valueChars).toBe(10_000);
});
it('never lets an answer look like a sentence of the page', () => {
  expect([true, false, '', 'Signed by the bank'].map(describeAnswer)).toEqual(['ticked', 'not ticked', 'left empty', '“Signed by the bank”']);
  expect(['answers.pets', 'initials', 'signature.typedName'].map(signingIssueLabel)).toEqual(['', '', 'Your name']);
  expect(issueMessage({ issues: [{ path: 'answers.pets', message: 'Pets has to be filled in' }] })).toBe('Pets has to be filled in');
});
