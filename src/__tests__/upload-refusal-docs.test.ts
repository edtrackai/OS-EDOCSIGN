import { readFileSync } from 'node:fs';
import { expect,it } from 'vitest';
import { ERROR_DEFINITIONS } from '../contract/index.js';

it('documents every file refusal with a distinct actionable error',()=>{
  const readme=readFileSync('README.md','utf8');
  const refusals=Object.entries(ERROR_DEFINITIONS).filter(([code])=>
    (code.startsWith('document_')&&code!=='document_not_opened')||code==='unsupported_media_type'||code==='storage_limit');
  expect(refusals.length).toBeGreaterThanOrEqual(9);
  expect(new Set(refusals.map(([,error])=>error.message)).size).toBe(refusals.length);
  for(const [code,error] of refusals){
    expect(readme).toContain('| `'+code+'` |');
    expect(error.message).toMatch(/\b(?:upload|send|reduce|split|remove|print|ask|open)\b/i);
  }
});
