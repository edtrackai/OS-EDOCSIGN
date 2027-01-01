import { PDFDocument, PDFName, PDFString } from 'pdf-lib';

// A small, ordinary form whose field values have stored appearance streams.
export async function filledForm() {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([612, 792]);
  page.drawText('Test document', {x:40,y:740});
  const form = pdf.getForm();
  const text = form.createTextField('Reference');
  text.setText('Filled value 42');
  text.addToPage(page, {x:40,y:670,width:200,height:30,borderWidth:0});
  const check = form.createCheckBox('Confirmed');
  check.addToPage(page, {x:40,y:625,width:22,height:22,borderWidth:0});
  check.check();
  const stamp = pdf.context.register(pdf.context.flateStream('0 0 1 rg 0 0 30 15 re f', {
    Type:'XObject',Subtype:'Form',BBox:[0,0,30,15],
  }));
  page.node.addAnnot(pdf.context.register(pdf.context.obj({
    Type:'Annot',Subtype:'Stamp',Rect:[80,625,110,640],AP:{N:stamp},F:4,
  })));
  page.node.addAnnot(pdf.context.register(pdf.context.obj({
    Type:'Annot',Subtype:'Link',Rect:[40,580,140,600],F:4,Border:[0,0,0],
    A:{S:'URI',URI:PDFString.of('https://example.com')},
  })));
  await pdf.attach(Buffer.from('Test attachment'), 'example.txt', {mimeType:'text/plain'});
  form.updateFieldAppearances();
  // Stored appearances are complete; no reader needs to invent them.
  form.acroForm.dict.delete(PDFName.of('NeedAppearances'));
  return pdf.save({updateFieldAppearances:false});
}
