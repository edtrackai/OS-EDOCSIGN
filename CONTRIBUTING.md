# Working on this project

## Layout

`src/contract/` is the agreement between the parts: wire formats (`model.ts`), errors (`errors.ts`),
addresses (`routes.ts`) and interfaces (`ports.ts`). Build against it and never around it.

| Part | Lives in | Implements |
|---|---|---|
| PDF engine | `src/pdf/` | `PdfEngine` |
| Lifecycle and storage | `src/lifecycle/`, `src/store/` | `SigningService`, `Store`, `BlobStore` |
| HTTP API and keys | `src/http/`, `src/keys/` | `ApiKeyService`, the `/v1` and `/link` routes, OpenAPI |
| Webhooks | `src/webhooks/` | `WebhookService` |
| Pages | `src/page/` | signing page, placement page |
| Wiring | `src/index.ts`, `src/server.ts`, `examples/` | start-up, worker loop, email |
| Files for other software | `connect/` | the same calls in each language, proved by `connect/cases.json` |

A part imports the contract and its own files, not another part. Wiring joins them together.

## Rules that protect signers and customers

- Account data is read and written only through `Store.forAccount`. PostgreSQL row-level security is
  forced on every table that holds account data. The service connects as a role that neither owns the
  tables nor is a superuser, because both can bypass it, and refuses to start otherwise. Another
  account's record answers `not_found`, the same as one that does not exist.
- API keys and link tokens are stored only as SHA-256 hashes and compared in constant time. The full
  value is shown or sent once. Never log keys, tokens, signature images or document bytes.
- Every bad signing or placement link gives the same `link_invalid` answer, whatever the reason.
- Link tokens travel in the URL fragment (`#t=...`) and then in the `Authorization` header, so they
  stay out of server logs and referrers.
- Evidence is append-only. The original document's hash is checked before sealing.
- State changes lock the request row, and any email or webhook is queued in the same transaction.
- Parse all outside input with the contract's Zod schemas. Return fixed messages from
  `ERROR_DEFINITIONS`, never the text of a caught error.
- Webhook addresses must be public HTTPS addresses. Check the address that is actually connected to,
  and do not follow redirects.
- No real secrets in the repository or in tests. Tests make their own keys when they run.

## Checks

Node 22 or newer, pnpm, strict TypeScript, ES modules (relative imports end in `.js`).

```sh
pnpm install
pnpm typecheck
pnpm test
```

The files in `connect/` are copied by strangers, so they use nothing but the standard library of their language. `connect/tests/run.sh`
runs every case against a real service, and then takes out each protection once (`breaks.json`) to see that a case notices.
After a change in the example programs, `node connect/tests/guide.mjs --write` puts their code into the guide.

Database tests need PostgreSQL in `TEST_DATABASE_URL`. They fail, rather than skip, when CI has none.

Test behaviour through the interfaces, including the failure cases. This is security-sensitive code,
so tests are part of the work and not optional.

## Pictures in the README

`PICTURES=docs/pictures pnpm exec vitest run src/office/__tests__/pictures.test.ts` makes all pictures in `docs/pictures` again,
with invented people, from the service as it is now; it needs `TEST_DATABASE_URL` and Chrome (or `CHROME_EXECUTABLE`).
Run it after a visible change to the screens, and look at every picture before you commit it.
