# Changelog

## 0.2.0

- Office screens that other software can show inside its own pages: upload a PDF, name the signers, place the boxes, check, send, follow progress, remind, cancel and download. The connected software signs its users in and opens a short session for each of them; senders see their own documents and managers see the whole account.
- New scopes `sessions:create` and `sessions:create_manager`, new endpoints `POST /v1/office-sessions` and `POST /v1/office-sessions/end`, and the setting `OFFICE_FRAME_ORIGINS`.
- The record of a document made in the office screens names the person who made and sent it. Their confirmation is recorded when they send.
- A guide and a working example for connecting other software.
- The database changes from version 3 to 4. Existing documents, requests and evidence are kept. Run `migrate` after a backup, as described in the operator procedures.

## 0.1.0 — First release

- Self-hosted HTTP API with scoped, expiring API keys and account-isolated PostgreSQL storage.
- PDF inspection and preparation, ordered signers, hosted signing and placement pages, typed and drawn signatures, and emailed links.
- Sealed PDFs, certificates, evidence and independent verification of detached Ed25519 proofs, including key rotation and compromise reporting.
- Signed webhooks with retries, durable background jobs, operator recovery and deletion commands, account storage and email limits, and bounded file streaming.
- Local demo, production HTTPS configuration, example clients and operator procedures. See the README for limitations and untested environments.
