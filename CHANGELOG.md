# Changelog

## 0.17.0

Somebody who had never seen the project built it into a small program with nothing but the guide. This version repairs what cost them time or trust.

- **The emails read like letters.** The invitation greets the person, says who asks, for what and until when, and that nothing is signed until they confirm it at the end. Its first line says that it comes through a signing service which has not checked the name of the sender, and the sender's own message stands at the end. The other emails are written in the same way, and the long codes of the files are on the certificate and in the proof file, not in the email any more.
- Placing a box takes one press on the page. The controls are beside the document, or in a bar below it on a phone, and a new box appears where you can see it.
- The list of documents shows who signs, so documents with the same title can be told apart.
- After the last signature the page finds out by itself when the signed files are ready. The page for the files explains them in plain words.
- `docs/connect.md` begins with a short way from nothing to the first signed document in your own software, with a smallest program for Node, PHP and Python. Its commands are tried word for word before every release.
- `insufficient_scope` names the permission that the key does not have, and the connection files for Node, PHP and Python put the sentence of the service into their error, always as one line without control signs. They also say clearly when a new customer has no name. Copy them again to get this.
- When the address of your software is missing in `OFFICE_FRAME_ORIGINS`, a sentence says which address to add, in place of an empty frame. Copy `osedocsign-frame.js` again to get this. Links to the office screens end with `&tells=1` now: pass them on unchanged.
- A webhook address that is not public https is refused with a sentence that says why. Python on Windows no longer waits two seconds for each call to `localhost`, and the example programs in PHP and Python take their port from `PORT`.
- The mail catcher of the local trial keeps working, with its emails, when the service is stopped, restarted or gets a changed setting.
- The local trial looks at its ports before it builds anything, and `TRIAL_PORT` and `TRIAL_MAIL_PORT` choose others. After a start that failed half-way, run the same command again. It keeps the keys and every document.
- `sudo osedocsign check-mail you@example.com` sends a test email and says in plain words what is wrong.
- The guide for operators begins with "Your first day": which server, emails that arrive, a backup in another place, and how to hear that the service is down.
- The database does not change.

## 0.16.0

- **Run `migrate` when you upgrade, and stop every old instance first.** The database changes from version 10 to 11. Everything that exists is kept. Earlier versions do not start with it any more, because they would send documents for an account that is closed. With the script, `sudo osedocsign upgrade 0.16.0` does all of it.
- A customer can leave. Software with many customers can close the account of one, open it again and erase it, with the scope `accounts:manage` that it already has. In a closed account nothing new begins, and finished files stay available. See [When a customer leaves](docs/connect.md#when-a-customer-leaves).
- An erase needs the id and the name of the account, happens 30 days later by default (`ERASE_AFTER_DAYS`) and not before the download links end that signers were promised, and can be called back until then. It takes everything of the customer. One row stays, without anything about a person.
- New answer `account_closed` (409) of every call that would start something in a closed account.
- `GET /v1/accounts/{accountReference}` shows where an account stands and, once it is closed, how much is in it. `GET /v1/documents/{documentId}/file` gives the PDF of a template back, so that a customer can take everything along.
- The operator has the commands `account`, `close-account`, `reopen-account`, `erase-account` and `closed-accounts`, and `delete-template`, which erases a template with all its versions and PDFs.
- After a restore on the same server, customers who were erased since the backup come back shut, and `send-waiting` names them. That is still known after several restores, also of a backup from before they were customers. No planned erase happens by itself after a restore.
- The certificate no longer promises that the sender can get a file from the service for ever.
- On the page for signing, a second press after **Next** signs only when the last step could be seen for a moment, also when the page hangs.
- In a language that writes amounts with a comma, the page for signing shows the amount in that way too, beside the English one that is printed.
- A file with the texts of a page is confirmed with a fingerprint. After any change it is a draft again until somebody confirms the new words.
- A trial with a draft of a language is marked in every email and on the certificate too. The evidence has `statement.draft` then.
- `compose.yaml`, which is for trials, starts PostgreSQL like the server script does. Another program of the computer with the number 999 can no longer read the database.
- `docs/operators.md` says how to compare a download with the project.

## 0.15.0

- Other languages for the people who sign. Each can read the page, the refusals and the emails in their own language, and change it at the top of the page. What they filled in stays, and they tick the agreement again in the new language. Without the new setting `SIGNING_LANGUAGES` everything stays in English.
- **No language can be used for real signatures yet.** Polish and Romanian are there as drafts that nobody has confirmed. They can be tried on your own computer, where every page says so. On a real address the service writes a warning to its log and uses English. `docs/translating.md` says how to correct, confirm or add a language.
- The signer agrees to one statement, in the language of the page. The evidence and the certificate have exactly those words, their version, and the English ones that they were translated from, marked as not shown. The certificate of an English signature is the same as before.
- In the API, `signers[].language` when a request is made, and also for each person of a template. `GET` and `PUT /v1/account/language` are for the default of a customer, with the scope `look:manage`. The signing view has `language` and `notes`, and a signature gives back `consent.language` and `consent.wordsSha256`. Left out means English.
- When one template goes to many people, each row can name the language of its signers: in the API as `language` beside the name, and in a table as a column.
- Where people write amounts with a comma, the page takes `1250,50`. The API still takes `1250.50` only.
- A screen reader no longer reads the title, the message and the questions of the sender as if they were in the language of the page.
- Whoever sends the rest of a batch is also asked before a document goes out again whose email could not be delivered, when the same reached somebody with another table in the meantime.
- The email with the finished files says in words until when they can be downloaded, for example 2 April 2027 at 09:30 UTC.
- The database does not change. Finish or cancel requests in other languages before you go back to an older version, because it would print the words without the English ones.

## 0.14.0

- **Run `migrate` when you upgrade, and stop every old instance first.** The database changes from version 9 to 10. Everything that exists is kept. Earlier versions do not start with it any more, because they do not know what is still to be sent. With the script, `sudo osedocsign upgrade 0.14.0` does all of it.
- One template to many people. Under **Send to many** in the office screens, somebody gives a table as a CSV file or pastes it, says which column is which, sees everything that is wrong with the row numbers of the spreadsheet, looks at any of the finished documents and confirms once. Afterwards they see what became of each row, can stop, send the rest again, and save the list or only the rows that did not go out.
- Dates and amounts are never guessed. When a column does not show whether the day or the month comes first, or which sign stands before the pennies, the page asks.
- In the API `POST /v1/batches`, with up to 500 rows, an optional check beforehand, and calls to follow, stop and continue. Every row becomes an ordinary request, which names its batch and row. New webhook `batch.finished`.
- Batches use at most half of the daily email allowance of the account, and together with reminders three quarters. A reminder can therefore wait a day longer than before when both are busy.
- New operator command `delete-batch`. After a restore nothing that was being sent to many people goes on by itself, and `send-waiting` names it.
- Without the new screens and calls nothing changes, and no existing key gets new rights.

## 0.13.0

- **Run `migrate` when you upgrade, and stop every old instance first.** The database changes from version 8 to 9. Everything that exists is kept. Earlier versions do not start with it any more, because they do not know who may sign in. With the script, `sudo osedocsign upgrade 0.13.0` does all of it.
- People can sign in to the service itself and use the office screens without other software. It is off: only with `SIGN_IN=email` do these pages and addresses exist. Nobody can register. See [People who sign in here](docs/operators.md#people-who-sign-in-here).
- Senders sign in with a code from an email and see only the documents they made. Managers sign in with the finger, face or PIN of their own device. To set it up they need a code from an email and a setup code that somebody gives them in person or by phone, so a mailbox alone never opens all documents of a company.
- Managers add and remove people under **People**, and give somebody a new setup code when a device is lost. Each of these needs their device again after ten minutes, and all managers get an email about a new manager or a new device.
- One browser has one sign-in. It ends after 2 hours without use and after 8 hours in any case, and at once when the person is removed.
- On a server made with the script, the installation asks whether people sign in here, and there are the commands `company`, `person` and `end-sign-ins`, which signs everybody out at once. Switching sign-in off does that too. A restore signs everybody out, and nobody can sign in until `send-waiting`, which shows who is back.
- Without the script: `person add`, `person list`, `person remove` and `person new-device`, and after a restore by hand `end-sign-ins`.
- The evidence and the certificate say when a person signed in here and how, by email code or by device. For connected software they say the same as before.
- Connected software cannot use an id for a person that looks like the ones of these people: `mem_` and 26 letters or figures.
- Nobody has tried this on a real iPhone, Android phone or Mac yet, only with the virtual device of Chrome.
- The signing page says "Message from the sender:" before the words of the sender.
- An answer to too many calls (429) now always says with `Retry-After` how long to wait.
- The example programs give up an event only after a try has failed, also when they were off for days or the clock of the computer was wrong.

## 0.12.0

- **Security: everybody should upgrade. Look first whether somebody could have read your keys.** In 0.10.0, 0.11.0 and every container from before, the service ran with the user number 1000 and its database with 999. Another person or program with one of these numbers on your server could read the keys and passwords, without `sudo`. Run `getent passwd 1000 999`. If it shows nobody, or only yourself and you may use `sudo` anyway, and no web site or other program runs as that user, the upgrade is enough: `sudo osedocsign upgrade 0.12.0`. Otherwise **the upgrade alone is not enough**: afterwards also change the keys, as [When somebody may have read the keys](docs/operators.md#when-somebody-may-have-read-the-keys) says. Without the script, build the container again. The service now has the number 61071, which nobody gets by itself. With the script, the database also refuses programs that only share its number.
- `osedocsign new-passwords` replaces the passwords of the database. The service is off for some seconds.
- A file that you give the service in `compose.override.yaml` must be readable for the new number. Inside `/opt/osedocsign` the script takes care of that. For one from elsewhere the upgrade stops before the old version does, and prints the command. With Compose files of your own nobody checks it: give a private key the owner 61071 and the mode 600, and a certificate 644. Never make a private key readable for everybody.
- On a server where the script also runs Caddy, the service believes the internet address of a signer only when that Caddy names it. Before, a user or container of the same server who had a signing link could choose the address that goes into the evidence. With a web server of your own (`--way behind`) or a Caddyfile of your own this protection is off. For installations without the script there is the new setting `PROXY_SECRET`.
- The backup in `compose.production.example.yaml` no longer shows the database password in the list of running programs. If others have an account on a computer where it ran, change that password.
- A restore over a database from before 0.11.0 works, and `send-waiting` leaves out reminders that can no longer go out.
- Files to copy for Node, PHP and Python in `connect/`. They make links for your people, store PDFs, send without the screens, fetch the finished files, cancel, and read webhooks, with the same calls in each language and without any package.
- Each of them registers a webhook for every customer by itself when you give it an address and a place for the secrets.
- A small example program for each of the three languages. The guide "Connect your software" shows their code, and they are tested with every change.
- The same list of cases proves the three files against the real service, each with the oldest version of the language that is still supported and the newest. It is in `connect/cases.json`, also for somebody who writes a file for another language.
- Nothing changes in the HTTP API, and no migration is needed when you come from 0.11.0. Keys and software that work now go on working.
- The example program now prints an address with a key in it, and only that address opens it. Nobody who finds the program from outside gets a link to the signing screens.
- `examples/connect/server.mjs` no longer exports `officeLink`. Use `link` from `connect/node/osedocsign.mjs`.
- The first page shows what the screens look like, and says in three steps how to begin. There are forms for faults and ideas.

## 0.11.0

- **Run `migrate` when you upgrade, and stop every old instance first.** The database changes from version 7 to 8. Everything that exists is kept. Earlier versions do not start with it any more, because they know neither reminders nor logos.
- Automatic reminders. Whoever has not signed gets the invitation again every few days, with "Reminder:" in front, the same link and the date until which it can be signed. At most 5 for each person, and none in the last 12 hours.
- In the office screens the last step before sending has one choice: never, every 2 or 3 days, or every week. It starts with every 3 days for a document that somebody makes by hand. A sent document shows when the next reminder goes out, with a button to stop or start them.
- In the API, `remindEveryDays` when a request is made, also from a template and in the `start` of an office session. A template can have its own. `PUT /v1/signature-requests/{requestId}/reminders` changes or stops them later, and the request shows `reminders`.
- Reminders use at most half of the daily email allowance of the account, and leave room in the one of each address. Invitations can use all of it.
- The evidence and the certificate have the reminders that the mail server accepted. One can be missing when the request changed or the service stopped at the moment it was on its way.
- Without the new field nothing changes. Requests that are on their way get no reminders until somebody asks for them, and every answer stays as it was.
- An account can have a logo and one colour. People see them on the pages for signing, for placing boxes and for the finished files, in the office screens and in the emails. `PUT /v1/account/look` sets the colour and `PUT /v1/account/look/logo` the logo, with a key that has the new scope `look:manage`.
- The service reads the logo in a closed-off process, makes a new picture of it and never passes the uploaded file on. Every colour can be used: where it would be hard to read, the pages use a darker or lighter tone.
- The name of the sender always stands next to the logo. Warnings, the words that people agree to, the finished PDF and the certificate look the same for everybody. Without a logo and a colour nothing changes.
- On a server made with the script, `status` and `send-waiting` also count reminders that are due, `send-waiting` names them, and a restore says whose logo and colour change back.

## 0.10.0

- Put it on a server with one script. `server/osedocsign.sh install` needs only Docker on a Linux server. It asks a few questions, checks the mail account, makes the keys, and starts the service with its database and an HTTPS certificate, or behind a web server that is there already.
- One command for what comes after: products and their keys, the websites that may show the screens, status, backups, restore, upgrades and the operator commands.
- A backup every day that is read again after it was written. `export` makes one with a password for another computer, and `check-backup` restores one into a throwaway database and checks every document in it.
- `restore` brings a server back on an empty computer. It sends no emails and webhooks until you say that the old server is off.
- `upgrade` makes a backup, goes on with the old version when the database could not be changed, and prints the way back when the new one does not start.
- New option `serve --outgoing-work=hold`: the service answers, and sends and finishes nothing.
- Installations without the script stay as they are. The database does not change after 0.8.0.
- `compose.yaml` names the system inside the image of PostgreSQL, `postgres:16-trixie`. It is the image that `postgres:16` is today, so nothing has to be done. A later change of that system would change how text is sorted, and must not happen unseen.

## 0.9.0

- The page for signing is made for phones first. The document comes first, and a bar at the bottom always says what is next and takes people there. It never signs and never ticks anything, and a second press right after it is ignored.
- Pressing a box on the document opens its field, and "Show" goes back to the box. On a wide screen the document stands beside the form and stays there while the form is scrolled.
- Turning pages takes one line, also in the office screens. Everything that is needed now and then is behind "More". What has to be read and agreed to before signing is the same as before.
- The certificate is easier to read. The first page says what it is, who sent it, that everybody has signed and when the last signature was recorded. Then there is one block for each signer, with the signature as it was typed or drawn and what this person filled in, and then what the service recorded, step by step. Hashes, IDs, exact times, statements and everything else for checking come last.
- Every page has its number and the ID of the request.
- Names, email addresses and all other texts from people stand in quotation marks. Quotation marks inside them are printed as plain ones, and their further lines are moved in, so that no text can pass for a sentence of the service.
- When the same thing was recorded more than five times for the same person, for example by reminders over months, the certificate prints the first and the last one, and how many there were in between. One from another IP address or browser is printed too. Only when there are many hundreds of different ones are those shortened as well, and the certificate then says how many are not printed. Of a browser description it prints at most 400 letters. The evidence still has all of it. Before, a request with tens of thousands of events could never be finished.
- Everything else that the certificate stated before is still there, and the finished PDF is the same as before.

## 0.8.0

- **Run `migrate` when you upgrade, and stop every old instance first.** The database changes from version 6 to 7. Everything that exists is kept. Earlier versions do not start with it any more, because they would let somebody sign without what they were asked for.
- Signers can fill something in: a tick, a text, a date, an amount, and their initials on every page that needs them. They see on the document exactly what will be printed before they sign.
- The finished PDF has all of it in its place. The certificate lists for each signer what they filled in, in quotation marks, and says what was not ticked or left empty.
- On the signing page, more than three boxes are in a closed list that opens on a press. What earlier signers filled in always stays in sight.
- Both screens where boxes are placed offer the new boxes, ask for the question next to the chosen box, and can copy a box to every page.
- In the API, `placement` can have `inputs` and boxes of the type `initials`, also in templates and in the `start` of an office session. `signers[].answers` has what was filled in, only when one request is read.
- "Change the details" keeps what signers are asked for. When a name no longer fits its box in such a draft, the correction is refused instead of moving the signatures to a page at the end.
- Requests without the new boxes stay exactly as they were, with the same words to agree to.
- Open office screens can end soon after somebody lost access. `POST /v1/office-sessions` takes an optional `confirmEveryMinutes`, and your server says with `POST /v1/office-sessions/confirm` that the person may go on. Without the new field nothing changes. The browser file in `examples/connect` asks your server when you give it `keepOpen`.

## 0.7.0

- A digital signature inside the finished PDFs, which ordinary PDF programs can check. The sealed PDF and its certificate get it when you set `PDF_SIGNING_CERTIFICATE`, with your own key file (`PDF_SIGNING_KEY`) or through a small program that asks a cloud service or other hardware for it (`PDF_SIGNING_URL`, `PDF_SIGNING_TOKEN`). `examples/pdf-signer` has one for Google Cloud KMS.
- `PDF_TIMESTAMP_URL` adds a time that somebody else confirms.
- Every signature and every timestamp is checked before a finished file is saved. A document is never finished without its signature when one is set.
- The certificate and the evidence name the signing certificate. In the API this is the new optional `signingCertificate` of the `completed` event.
- The service warns 30 days before the certificate ends. With an expired one, nothing can be sent (`signing_certificate_invalid`), and what everybody has signed can be finished after the renewal.
- Without these settings every finished file stays the same, byte for byte.
- The worker that reads PDFs no longer gets the settings of the service, which hold its keys and passwords. It never used them.
- Webhooks have a place of their own in the queue, so that slow finishing cannot hold them up.
- No migration is needed when you come from 0.4.0 or later.

## 0.6.0

- A "Send for signing" button on the records of your own software. `POST /v1/office-sessions` takes an optional `start`: a template with people and texts, or a PDF that your software made. The office screens open with that document ready to check and send. When something is missing, they open the form with what is known and mark the first problem.
- Pressing the button again shows the document that was made before, wherever it stands, and offers to make another one.
- The screens tell the page around them when a document was sent, with the message `osedocsign:sent` and the id of the request. The browser file in `examples/connect` passes it on.
- The example software has a record with two such buttons, and the guide has samples for PHP and Python.
- `values` and `metadata` with more keys than there can be are refused before they are read.
- `GET /openapi.json` is limited to 60 calls per minute for each address, and has an `ETag`.
- No migration is needed when you come from 0.4.0 or 0.5.0, and sessions without `start` work as before.

## 0.5.0

- Blanks in templates. Managers say what changes from one document to the next, for example an address, a date or a rent, and where it is printed. Whoever uses the template fills it in and sees the finished PDF before sending it.
- The filled-in PDF is a new document, and it is exactly what people read and sign. The evidence and the certificate name the template, its version and the texts. The PDF of the template never changes, and a template never keeps what was filled in.
- In the API, a template can have `blanks`, and a request from a template takes `values`. `template.values` and the new warning `value_printed_as_codes` only appear for templates with blanks. Everything else stays as it was.
- `delete-request` also deletes the PDF that was filled in for the request, unless another request uses it.
- No migration is needed when you come from 0.4.0.
- **Fixes two ways to make the service slow for everybody. They concern every earlier version, so please upgrade.** Large messages with many made-up fields kept the whole service busy for seconds, and nobody needed a login for it. A very long name or typed signature in many boxes did the same.
- A JSON message can have at most 256 kB and 5,000 values, and has to be UTF-8. Signing takes 1.1 MB because of the drawing. The largest request that the other limits allow still fits. An answer names at most 50 problems.
- The certificate puts the title, reasons and the browser description in quotation marks, like the filled-in texts.
- Names and texts with one of three characters that have no picture (U+2028, U+2029 and U+FFFC) show its code.

## 0.4.0

- **Run `migrate` when you upgrade.** The database changes from version 5 to 6. Everything that exists is kept. Make a backup first, as described in the operator procedures.
- Templates. A PDF is set up once with its roles and signature boxes, and after that only the people are named. In the office screens managers make, change and put away templates, or save a draft as one, and everybody can use them.
- Changing a template makes a new version. Earlier versions are permanent, and a request, its evidence and its certificate name the version they were made from.
- New API calls for templates with the new scopes `templates:read` and `templates:write`, and `POST /v1/signature-requests/from-template` with the scope `requests:write`. No existing key gets a new scope.
- `delete-document` refuses a PDF that a template uses, and says why.
- "Change the details" keeps an order in which some people sign at the same time and others after them.
- In the office screens, a message about a field goes away when the field is changed, and no longer squeezes the fields beside it.

## 0.3.0

- **Run `migrate` when you upgrade.** The database changes from version 4 to 5. Existing documents, requests, evidence, keys and open office sessions are kept. Make a backup first, as described in the operator procedures.
- One key for a whole product. A key with the new scope `accounts:manage` makes an account for each customer with `PUT /v1/accounts/{accountReference}`, and works in the one that the header `X-Signing-Account` names. Each customer's documents stay apart as before. Calls without the header are refused.
- Keys that belong to one account work exactly as before. An account that was made with `create-account` cannot be moved under a product's key; keep using its own key.
- The email address of an office user can be left out. The certificate then shows their id next to their name.
- The certificate names the sending account as it was called when the document was sent.
- A call that is still being sent when its key is revoked or expires is refused when it arrives.
- The limit on API calls from one address is 3000 per minute instead of 600, because one server now calls for many customers. The limits for each key stay.
- The guide, the samples in PHP and Python and the example software use one key for all customers.

## 0.2.1

- A client that queued several requests on one connection and then left could keep its places for uploads, downloads and answers until the service was restarted. They are now given back when the connection ends. This matters most when the service is reachable without a proxy in front of it. Nothing else changes, and no migration is needed.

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
