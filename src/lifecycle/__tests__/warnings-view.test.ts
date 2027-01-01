import {expect,it} from 'vitest';
import {databaseUrl} from '../../store/__tests__/database.js';
import {fixture,origin} from './fixture.js';
import {SigningViewSchema} from '../../contract/index.js';

it.skipIf(!databaseUrl)('names printed as codes are warned about and signing view exposes earlier signatures',async()=>{
  const f=await fixture();
  try{
    f.setNamePrinter(name=>name==='Signer 0'?'[U+1234]':name);
    const r=await f.create([1,2]);
    expect(r.warnings).toEqual([{code:'name_printed_as_codes',signerId:r.signers[0]!.id,printed:'[U+1234]'}]);
    await f.invite();await f.sign(r.id,f.token(0));await f.invite();
    const view=await f.service.openSigning(r.id,f.token(1),origin);
    expect(view).toEqual(SigningViewSchema.parse(view));
    expect(view.addsSignaturePage).toBe(true);
    expect(view.printedDate).toMatch(/ UTC$/);
    expect(view.signers[0]?.signature).toEqual({method:'typed',typedName:'Signer 0'});
    expect(view.signers[0]).not.toHaveProperty('email');
  }finally{await f.db.close();}
});
