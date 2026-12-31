# OSDOCUSIGN

An open-source e-signature service that any software can connect to.

Send it a PDF and the people who need to sign. It emails each person a private link, collects their
signatures in the order you choose, and gives you back:

- a **sealed PDF** with every signature on it,
- a **certificate** showing who signed, when and how,
- an **evidence trail** you can keep.

> **Status: in development.** The API contract is in place and the service is being built against it.
> It is not ready for real documents yet.

## How it will work

1. Your software uploads any PDF: `POST /v1/documents`.
2. It names the signers and where they sign: `POST /v1/signature-requests`. You can give exact
   positions, let a person pick them on a hosted page, or have a signature page added at the end.
3. Each signer opens their link, reads the document, and draws or types their signature.
4. Your software receives a signed webhook and downloads the finished files.

[`examples/outside-client/client.mjs`](examples/outside-client/client.mjs) shows the whole
conversation using nothing but HTTP. The exact formats are in [`src/contract`](src/contract).

## Running it

It needs Node 22 or newer and PostgreSQL. Setup instructions will be added with the first working
version.

## What it does not do

It makes simple electronic signatures. It does not check whether a document needs something stronger,
such as a deed, a witness or a qualified signature. The sender has to confirm that for each document.
Nothing here is legal advice.

## Author and licence

Created by Shah L. Released under the [MIT licence](LICENSE), so anyone can use, change and share it.

This is an independent project. It is not made by, connected to or endorsed by Docusign, Inc., whose
name is its own trademark.
