import { expect, it } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { engine } from './fixtures.js';

it('accepts a linked incremental revision and refuses two definitions in one revision',async()=>{
  const pdf=await PDFDocument.create(); pdf.addPage([200,200]);
  const original=Buffer.from(await pdf.save({useObjectStreams:false})).toString('latin1');
  const xref=Number(/startxref\s+(\d+)/.exec(original)![1]);
  const page=pdf.getPage(0).ref.objectNumber;
  const revision=`${page} 0 obj\n<< /Type /Page /Parent 1 0 R /MediaBox [0 0 300 200] /Resources << >> >>\nendobj\n`;
  const offset=original.length+1;
  const linked=original+'\n'+revision+`xref\n${page} 1\n${String(offset).padStart(10,'0')} 00000 n \ntrailer\n<< /Size 20 /Root 2 0 R /Prev ${xref} >>\nstartxref\n${offset+revision.length}\n%%EOF\n`;
  await expect(engine.inspect(Buffer.from(linked,'latin1'))).resolves.toMatchObject({pages:[{widthPt:300,heightPt:200}]});
  const missingSize=linked.replace('/Size 20','/Smze 20');
  await expect(engine.inspect(Buffer.from(missingSize,'latin1'))).rejects.toMatchObject({code:'document_unreadable'});
  const ambiguous=original.slice(0,xref)+revision+original.slice(xref).replace(/startxref\s+\d+/,`startxref\n${xref+revision.length}`);
  await expect(engine.inspect(Buffer.from(ambiguous,'latin1'))).rejects.toMatchObject({code:'document_unreadable'});
},15000);

it('accepts agreeing hybrid references and refuses conflicting definitions',async()=>{
  const pdf=await PDFDocument.create(); pdf.addPage([200,200]);
  const original=Buffer.from(await pdf.save({useObjectStreams:false})).toString('latin1');
  const oldXref=Number(/startxref\s+(\d+)/.exec(original)![1]);
  const page=pdf.getPage(0).ref.objectNumber;
  const oldPage=original.indexOf(`${page} 0 obj`);
  const revision=`${page} 0 obj\n<< /Type /Page /Parent 1 0 R /MediaBox [0 0 300 200] /Resources << >> >>\nendobj\n`;
  const pageOffset=original.length+1;
  const prefix=Buffer.from(original+'\n'+revision,'latin1');
  const streamOffset=prefix.length;
  function hybrid(agree:boolean){
    const entry=Buffer.alloc(7);entry[0]=1;entry.writeUInt32BE(agree?pageOffset:oldPage,1);
    const stream=Buffer.concat([Buffer.from(`19 0 obj\n<< /Type /XRef /Size 20 /W [1 4 2] /Index [${page} 1] /Length 7 >>\nstream\n`),entry,Buffer.from('\nendstream\nendobj\n')]);
    const xref=prefix.length+stream.length;
    const table=Buffer.from(`xref\n${page} 1\n${String(pageOffset).padStart(10,'0')} 00000 n \n19 1\n${String(streamOffset).padStart(10,'0')} 00000 n \ntrailer\n<< /Size 20 /Root 2 0 R /Prev ${oldXref} /XRefStm ${streamOffset} >>\nstartxref\n${xref}\n%%EOF\n`);
    return Buffer.concat([prefix,stream,table]);
  }
  await expect(engine.inspect(hybrid(true))).resolves.toMatchObject({pages:[{widthPt:300,heightPt:200}]});
  await expect(engine.inspect(hybrid(false))).rejects.toMatchObject({code:'document_unreadable'});
},15000);
