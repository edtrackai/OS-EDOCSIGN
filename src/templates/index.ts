import { EsignError, TemplateSchema, TemplateSummarySchema } from '../contract/index.js';
import type { AccountTx, Caller, Clock, IdGenerator, OfficeTemplate, PdfEngine, SaveTemplateInput, Store, StoredTemplate, StoredTemplateVersion, TemplateService } from '../contract/index.js';

/** Documents that were set up once. Making a request from one is part of the signing lifecycle. */
export function createTemplateService({ store, pdf, clock, ids }: {
  store: Store; pdf: Pick<PdfEngine, 'assertPlacement'>; clock: Clock; ids: IdGenerator;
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
  const write = async (tx: AccountTx, caller: Caller, template: StoredTemplate, content: Omit<SaveTemplateInput, 'baseVersion'>, version: number, save: (next: StoredTemplate) => Promise<void>) => {
    const { name, documentId, title, message, expiresInDays, roles, placement } = content;
    // A manager may use every document of the account, and so may a key.
    const { pages } = found(await tx.getDocument(documentId));
    // Nobody is named yet, so there are no names to measure.
    pdf.assertPlacement(pages, placement, []);
    const savedAt = clock.now().toISOString();
    const next: StoredTemplate = { ...template, name, version, savedAt };
    const made: StoredTemplateVersion = { accountId: caller.accountId, templateId: template.id, version, savedAt, name, documentId, title, message: message || null, expiresInDays, roles, placement,
      apiKeyId: caller.apiKeyId, ...(caller.person ? { personId: caller.person.id } : {}) };
    await save(next);
    await tx.insertTemplateVersion(made);
    return view(next, made);
  };
  const within = <T>(caller: Caller, tx: AccountTx | undefined, work: (tx: AccountTx) => Promise<T>) => tx ? work(tx) : store.forAccount(caller.accountId, work);

  return {
    list: caller => store.forAccount(caller.accountId, async tx => (await tx.listTemplates())
      .filter(template => caller.person?.role !== 'sender' || !template.archived).map(template => TemplateSummarySchema.parse(template))),
    get: (caller, id, version) => store.forAccount(caller.accountId, tx => read(tx, id, version)),
    getForOffice: (caller, id) => store.forAccount(caller.accountId, async (tx): Promise<OfficeTemplate> => {
      const template = await read(tx, id);
      // It is not in a sender's list either.
      if (template.archived && caller.person?.role !== 'manager') throw new EsignError('not_found');
      const { filename, pages, presentedSha256 } = found(await tx.getDocument(template.documentId));
      return { ...template, filename, pages, documentSha256: presentedSha256 };
    }),
    async create(caller, input, existing) {
      manages(caller);
      const at = clock.now().toISOString();
      const template: StoredTemplate = { accountId: caller.accountId, id: ids.next('template'), reference: input.reference ?? null, name: input.name, version: 1, archived: false, createdAt: at, savedAt: at };
      return within(caller, existing, tx => write(tx, caller, template, input, 1, next => tx.insertTemplate(next)));
    },
    async save(caller, id, input, existing) {
      manages(caller);
      return within(caller, existing, async tx => {
        const template = found(await tx.getTemplate({ id }, 'change'));
        if (template.archived) throw new EsignError('template_archived');
        if (template.version !== input.baseVersion) throw new EsignError('template_changed');
        return write(tx, caller, template, input, template.version + 1, next => tx.updateTemplate(next));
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
