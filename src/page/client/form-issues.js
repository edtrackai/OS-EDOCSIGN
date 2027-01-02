export function formIssues(error){
  return Array.isArray(error?.issues)?error.issues.filter(issue=>typeof issue?.path==='string'&&typeof issue.message==='string'):[];
}
const coordinateNames={x:'Left',y:'Top',width:'Width',height:'Height',page:'Page',type:'Box type',signer:'Signer',label:'What you ask',symbol:'Sign in front of the amount',size:'Size of the letters',maxLength:'Longest text'};
export function placementIssues(error,fields,signers){
  return formIssues(error).map(issue=>{
    const field=issue.path.match(/^(?:placement\.)?fields\.(\d+)(?:\.(\w+))?$/);
    const index=field?Number(field[1]):null,box=index===null?null:fields[index],control=field?.[2]??null;
    const person=issue.path.match(/^signers\.(\d+)(?:\..*)?$/);
    let label=person?signers[Number(person[1])]?.name:undefined;
    if(box)label='Box '+(index+1)+', '+(signers.find(p=>p.key===box.signer)?.name??box.signer)+' – '+box.type+', page '+box.page+(control?', '+(coordinateNames[control]??control):'');
    return {index:box?index:null,control:box?control:null,message:(label?label+': ':issue.path?issue.path+': ':'')+issue.message};
  });
}
export function signingIssueLabel(path){
  if(path.startsWith('signature.typedName'))return 'Your name';
  if(path.startsWith('signature.imagePng'))return 'Signature drawing';
  if(path.startsWith('signature.nameDifferenceAccepted'))return 'Different name confirmation';
  if(path.startsWith('consent'))return 'Agreement';
  if(path.startsWith('reason'))return 'Reason';
  if(path==='printedDate')return 'Printed date';
  if(path==='documentSha256')return 'Document';
  // The service names the question itself.
  if(path.startsWith('answers.')||path==='initials')return '';
  if(path==='earlierAnswersSha256')return 'What others filled in';
  return path;
}
export function issueMessage(error){return formIssues(error).map(issue=>issue.message).join('\n');}
