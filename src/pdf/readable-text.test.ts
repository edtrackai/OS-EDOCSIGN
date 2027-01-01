import { expect,it } from 'vitest';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { engine,fixture } from './fixtures.js';

it('wraps a long typed name into two lines at no less than six points',async()=>{
  const input=await fixture(), name='A'.repeat(24);
  const box={id:'field',signerId:'one',type:'signature' as const,page:1,x:10,y:10,width:60,height:18};
  expect(()=>engine.assertTypedSignature(name,[box])).not.toThrow();
  input.signers[0]!.signature={method:'typed',typedName:name};
  input.placement={mode:'fields',fields:[box]};
  const result=await engine.seal(input);
  const loading=getDocument({data:result.sealed});
  try {
    const doc=await loading.promise,page=await doc.getPage(1);
    const marks=(await page.getTextContent()).items.filter(item=>'str' in item && item.str);
    expect(marks).toHaveLength(2);
    expect(marks.map(item=>'str' in item?item.str:'').join('')).toBe(name);
    for(const item of marks) if('height' in item) expect(item.height).toBeGreaterThanOrEqual(6-0.001);
  } finally {await loading.destroy();}
},15000);
