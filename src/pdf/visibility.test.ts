import { expect, it } from 'vitest';
import { PDFDocument, PDFName, PDFDict, PDFString, PDFNumber, PDFBool } from 'pdf-lib';
import { engine, fixture } from './fixtures.js';

const n = PDFName.of;

async function layered() {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([400,500]);
  const group = pdf.context.obj({ Type: 'OCG', Name: PDFString.of('Layer') });
  const ref = pdf.context.register(group);
  const config = pdf.context.obj({ BaseState: 'ON', ON: [ref], OFF: [] });
  pdf.catalog.set(n('OCProperties'), pdf.context.obj({ OCGs: [ref], D: config }));
  page.node.set(n('Resources'), pdf.context.obj({ Properties: { Layer: ref } }));
  function content(data: string) {
    page.node.set(n('Contents'), pdf.context.register(pdf.context.flateStream(data)));
  }
  content('/OC /Layer BDC 0 0 20 20 re f EMC');
  return { pdf, page, group, ref, config, content };
}

it.each(['OFF', 'BaseState', 'Unchanged', 'View', 'Print', 'Export', 'Automatic', 'Action'] as const)(
  'refuses a used layer with hidden or environment-dependent %s state', async state => {
    const { pdf, group, ref, config } = await layered();
    if (state === 'OFF') config.set(n('OFF'), pdf.context.obj([ref]));
    else if (state === 'BaseState' || state === 'Unchanged') {
      config.set(n('BaseState'), n(state === 'BaseState' ? 'OFF' : 'Unchanged'));
      config.delete(n('ON'));
    } else if (state === 'Automatic') {
      group.set(n('Usage'), pdf.context.obj({ Zoom: { min: 2 } }));
      config.set(n('AS'), pdf.context.obj([{ Event: 'View', Category: ['Zoom'], OCGs: [ref] }]));
    } else if (state === 'Action') {
      pdf.catalog.set(n('OpenAction'), pdf.context.obj({ S: 'SetOCGState', State: ['OFF', ref] }));
    } else group.set(n('Usage'), pdf.context.obj({ [state]: { [state + 'State']: 'OFF' } }));
    await expect(engine.inspect(await pdf.save())).rejects.toMatchObject({ code: 'document_hidden_content' });
  }
);

it('accepts an always-on layer, including view, print and export usage applications', async () => {
  const { pdf, group, ref, config } = await layered();
  group.set(n('Usage'), pdf.context.obj({
    View: { ViewState: 'ON' }, Print: { PrintState: 'ON' }, Export: { ExportState: 'ON' },
    PageElement: { Subtype: 'FG' },
  }));
  config.set(n('AS'), pdf.context.obj(['View','Print','Export'].map(event => ({ Event: event, Category: [event], OCGs: [ref] }))));
  await expect(engine.inspect(await pdf.save())).resolves.toMatchObject({ pages: [{widthPt:400,heightPt:500}] });
});

it('accepts an unused off layer, including a property resource that is never referenced', async () => {
  const { pdf, config, ref, content } = await layered();
  config.set(n('OFF'), pdf.context.obj([ref]));
  content('0 0 20 20 re f % /OC /Layer BDC\n BT (/OC /Layer BDC) Tj ET');
  await expect(engine.inspect(await pdf.save())).resolves.toMatchObject({ pages: expect.any(Array) });
});

it('accepts an explicitly on layer in an off base configuration', async () => {
  const { pdf, config } = await layered();
  config.set(n('BaseState'), n('OFF'));
  await expect(engine.inspect(await pdf.save())).resolves.toMatchObject({ pages: expect.any(Array) });
});

it('refuses a hidden membership dictionary even when every group is on', async () => {
  const { pdf, ref, content } = await layered();
  content(`/OC << /Type /OCMD /VE [/Not ${ref}] >> BDC 0 0 20 20 re f EMC`);
  await expect(engine.inspect(await pdf.save({useObjectStreams:false}))).rejects.toMatchObject({ code: 'document_hidden_content' });
});

it('detects a hidden layer on a used Form XObject but ignores unused XObjects', async () => {
  const { pdf, page, ref, config, content } = await layered();
  config.set(n('OFF'), pdf.context.obj([ref]));
  const form = pdf.context.register(pdf.context.flateStream('0 0 20 20 re f', {
    Type:'XObject', Subtype:'Form', BBox:[0,0,20,20], OC:ref,
  }));
  page.node.set(n('Resources'), pdf.context.obj({ XObject: { LayerForm: form } }));
  content('0 0 20 20 re f');
  await expect(engine.inspect(await pdf.save())).resolves.toMatchObject({ pages: expect.any(Array) });
  content('/LayerForm Do');
  await expect(engine.inspect(await pdf.save())).rejects.toMatchObject({ code: 'document_hidden_content' });
}, 20000);

it('checks the optional group of a visible annotation but removes a hidden annotation first', async () => {
  const { pdf, page, ref, config, content } = await layered();
  config.set(n('OFF'), pdf.context.obj([ref]));
  content('0 0 20 20 re f');
  const annotation = pdf.context.obj({ Type:'Annot', Subtype:'Square', Rect:[40,40,60,60], F:0, OC:ref });
  page.node.set(n('Annots'), pdf.context.obj([pdf.context.register(annotation)]));
  await expect(engine.inspect(await pdf.save())).rejects.toMatchObject({ code: 'document_hidden_content' });
  annotation.set(n('F'), PDFNumber.of(2));
  await expect(engine.inspect(await pdf.save())).resolves.toMatchObject({ pages: expect.any(Array) });
});

it('normalises annotations and clears NeedAppearances in the presented and sealed documents', async () => {
  const pdf = await PDFDocument.create(), page = pdf.addPage([400,500]);
  function annotation(subtype: string, flags: number) {
    return pdf.context.register(pdf.context.obj({Type:'Annot',Subtype:subtype,Rect:[10,10,20,20],F:flags}));
  }
  const visible = annotation('Square', 0);
  const toggle = annotation('Circle', 256);
  const appearance = pdf.context.register(pdf.context.flateStream('0 0 10 10 re f',{Type:'XObject',Subtype:'Form',BBox:[0,0,10,10]}));
  for (const ref of [visible,toggle]) pdf.context.lookup(ref,PDFDict).set(n('AP'),pdf.context.obj({N:appearance}));
  const hidden = annotation('Text', 2);
  const noView = annotation('Text', 4 | 32);
  const popup = annotation('Popup', 4);
  const orphanPopup = annotation('Popup', 4);
  pdf.context.lookup(toggle, PDFDict).set(n('Popup'), orphanPopup);
  pdf.context.lookup(visible, PDFDict).set(n('Popup'), popup);
  pdf.context.lookup(popup, PDFDict).set(n('Parent'), visible);
  const widget = annotation('Widget', 2);
  const field = pdf.context.obj({FT:'Tx', T:PDFString.of('Field'), Kids:[widget]});
  const fieldRef = pdf.context.register(field);
  pdf.context.lookup(widget, PDFDict).set(n('Parent'), fieldRef);
  page.node.set(n('Annots'), pdf.context.obj([visible,toggle,hidden,noView,popup,widget]));
  pdf.catalog.set(n('AcroForm'), pdf.context.obj({ NeedAppearances:PDFBool.True, Fields:[fieldRef] }));
  const input = await fixture(pdf);
  input.placement = {mode:'fields',fields:[{id:'one',signerId:'one',type:'signature',page:1,x:20,y:20,width:100,height:30}]};
  for (const bytes of [input.presented,(await engine.seal(input)).sealed]) {
    const sealed = await PDFDocument.load(bytes, { updateMetadata:false });
    expect(sealed.getPage(0).node.Annots()?.size() ?? 0).toBe(0);
    for (const discarded of [visible,toggle,hidden,noView,popup,orphanPopup,widget,fieldRef]) expect(sealed.context.lookup(discarded)).toBeUndefined();
    expect(sealed.catalog.has(n('AcroForm'))).toBe(false);
  }
}, 15000);
