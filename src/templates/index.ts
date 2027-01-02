import { EsignError, TemplateSchema, TemplateSummarySchema } from '../contract/index.js';
import type { AccountTx, BlobStore, Caller, Clock, IdGenerator, OfficeTemplate, PdfEngine, PdfWork, SaveTemplateInput, Store, StoredTemplate, StoredTemplateVersion, TemplateInput, TemplateService } from '../contract/index.js';

/** Documents that were set up once. Making a request from one is part of the signing lifecycle. */
export function createTemplateService({ store, blobs, pdf, clock, ids }: {
  store: Store; blobs: Pick<BlobStore, 'get'>; pdf: Pick<PdfEngine, 'assertPlacement' | 'assertBlanks' | 'assertNoWordsCovered'>; clock: Clock; ids: IdGenerator;
}): TemplateService {
  const found = <T>(record: T | null): T => {
    if (record === null) throw new EsignError('not_found');
    return record;
  };
  /** In the office screens only managers look after templates. An API key was checked for its scope before. */
  const manages = (caller: Caller) => {
    if (caller.person && caller.person.role !== 'manager') throw new EsignError('insufficient_scope');
  };
  // What is private to the stored records stays here.
  const view = (template: StoredTemplate, version: StoredTemplateVersion) => TemplateSchema.parse({ ...template, ...version, id: template.id });
  const read = async (tx: AccountTx, id: string, version?: number) => {
    const template = found(await tx.getTemplate({ id }));
    return view(template, found(await tx.getTemplateVersion({ id, version: version ?? template.version })));
  };
  /** A version is kept for good, so what somebody filled in for one document must never get into it. */
  const original = async (tx: AccountTx, documentId: string) => {
    const document = found(await tx.getDocument(documentId));
    if (document.filled) throw new EsignError('invalid_request', { issues: [{ path: 'documentId', message: 'This PDF was filled in for one document. Use the PDF of the template that it was made from' }] });
    return document;
  };
  const write = async (tx: AccountTx, caller: Caller, template: StoredTemplate, content: Omit<SaveTemplateInput, 'baseVersion'>, version: number, checked: TemplateInput | undefined, save: (next: StoredTemplate) => Promise<void>) => {
    const { name, documentId, title, message, expiresInDays, remindEveryDays, roles, placement, blanks } = content;
    // A manager may use every document of the account, and so may a key.
    const { pages } = await original(tx, documentId);
    // Nobody is named yet, so there are no names to measure.
    pdf.assertPlacement(pages, placement, []);
    if (blanks?.length) {
      if (checked !== content) throw new EsignError('internal_error');
      pdf.assertBlanks(pages, blanks);
    }
    const savedAt = clock.now().toISOString();
    const next: StoredTemplate = { ...template, name, version, savedAt };
    const made: StoredTemplateVersion = { accountId: caller.accountId, templateId: template.id, version, savedAt, name, documentId, title, message: message || null, expiresInDays, ...(remindEveryDays ? { remindEveryDays } : {}), roles, placement, ...(blanks?.length ? { blanks } : {}),
      apiKeyId: caller.apiKeyId, ...(caller.person ? { personId: caller.person.id } : {}) };
    await save(next);
    await tx.insertTemplateVersion(made);
    return view(next, made);
  };
  const planCheck = async (caller: Caller, input: TemplateInput, tx: AccountTx): Promise<PdfWork<TemplateInput>> => {
    const { documentId, blanks } = input;
    if (!blanks?.length) return null;
    manages(caller);
    const { pages, presentedBlobKey, presentedSha256 } = await original(tx, documentId);
    pdf.assertBlanks(pages, blanks);
    return async () => {
      const bytes = found(await blobs.get(caller.accountId, presentedBlobKey));
      await pdf.assertNoWordsCovered(bytes, presentedSha256, pages, blanks);
      return input;
    };
  };
  const within = async <T>(caller: Caller, input: TemplateInput, tx: AccountTx | undefined, checked: TemplateInput | undefined, work: (tx: AccountTx, checked?: TemplateInput) => Promise<T>) => {
    if (tx) return work(tx, checked);
    const plan = await store.forAccount(caller.accountId, tx => planCheck(caller, input, tx));
    const done = await plan?.();
    return store.forAccount(caller.accountId, tx => work(tx, done));
  };

  return {
    list: caller => store.forAccount(caller.accountId, async tx => (await tx.listTemplates())
      .filter(template => caller.person?.role !== 'sender' || !template.archived).map(template => TemplateSummarySchema.parse(template))),
    get: (caller, id, version) => store.forAccount(caller.accountId, tx => read(tx, id, version)),
    getForOffice: (caller, id, version) => store.forAccount(caller.accountId, async (tx): Promise<OfficeTemplate> => {
      const template = await read(tx, id, version);
      // It is not in a sender's list either.
      if (template.archived && caller.person?.role !== 'manager') throw new EsignError('not_found');
      const { filename, pages, presentedSha256 } = found(await tx.getDocument(template.documentId));
      return { ...template, filename, pages, documentSha256: presentedSha256 };
    }),
    planCheck,
    async create(caller, input, existing, before) {
      manages(caller);
      const at = clock.now().toISOString();
      const template: StoredTemplate = { accountId: caller.accountId, id: ids.next('template'), reference: input.reference ?? null, name: input.name, version: 1, archived: false, createdAt: at, savedAt: at };
      return within(caller, input, existing, before, (tx, checked) => write(tx, caller, template, input, 1, checked, next => tx.insertTemplate(next)));
    },
    async save(caller, id, input, existing, before) {
      manages(caller);
      return within(caller, input, existing, before, async (tx, checked) => {
        const template = found(await tx.getTemplate({ id }, 'change'));
        if (template.archived) throw new EsignError('template_archived');
        if (template.version !== input.baseVersion) throw new EsignError('template_changed');
        return write(tx, caller, template, input, template.version + 1, checked, next => tx.updateTemplate(next));
      });
    },
    async setArchived(caller, id, archived) {
      manages(caller);
      return store.forAccount(caller.accountId, async tx => {
        const template = { ...found(await tx.getTemplate({ id }, 'change')), archived };
        await tx.updateTemplate(template);
        return TemplateSummarySchema.parse(template);
      });
    },
  };
}
