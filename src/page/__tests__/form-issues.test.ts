import {expect,it} from 'vitest';
import {formIssues,placementIssues,signingIssueLabel} from '../client/form-issues.js';
it('identifies the actual affected box, dimension and person and retains the service text',()=>{
  const issues={issues:[{path:'placement.fields.0.width',message:'Box width must be at least 60 points'},{path:'signers.0',message:'Each signer needs a signature field'}]};
  const result=placementIssues(issues,[{signer:'one',type:'signature',page:1,x:0,y:0,width:20,height:18}],[{key:'one',name:'Signer'}]);
  expect(result).toEqual([{index:0,control:'width',message:'Box 1, Signer – signature, page 1, Width: Box width must be at least 60 points'},{index:null,control:null,message:'Signer: Each signer needs a signature field'}]);
  expect(formIssues({issues:[{path:'signature.typedName',message:'Use a shorter name'}]})).toEqual([{path:'signature.typedName',message:'Use a shorter name'}]);
  expect(signingIssueLabel('signature.typedName')).toBe('Your name');
});
