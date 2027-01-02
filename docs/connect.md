# Connect your software

Your users stay in your software. They choose a sidebar item, the signing screens open inside your page,
and they can send documents without another account or password.

Your software signs people in, as it does now. When somebody opens the screens, **your server** asks the
signing service for a link for that person, and your page shows the link in a frame.

For Node, PHP and Python there is a file to copy that does the talking:

| Your language | Copy this file | A small complete program that uses it |
|---|---|---|
| Node 22 or newer | [`osedocsign.mjs`](../connect/node/osedocsign.mjs), with [types](../connect/node/osedocsign.d.mts) | [`server.mjs`](../examples/connect/server.mjs) |
| PHP 8.3 or newer, with curl | [`OsEdocsign.php`](../connect/php/OsEdocsign.php) | [`server.php`](../examples/connect/server.php) |
| Python 3.11 or newer | [`osedocsign.py`](../connect/python/osedocsign.py) | [`server.py`](../examples/connect/server.py) |

They need no packages. Each program has a place for your login (until then, only the address that it prints in the terminal opens it), the sidebar item, buttons on a record and the webhook.
For others, see [Another language](#another-language).

## From nothing to the first signed document

About ten minutes, on your own computer. You need what [the local trial](../README.md#running-it) needs, and Node, PHP or Python for your program. On Windows, use Git Bash.
No real email is sent. Type everything in one terminal, in the folder of OS-EDOCSIGN.

**1. Start the signing service**, if it does not run yet:

```sh
bash scripts/compose-demo.sh
```

**2. Say which page may show the screens.** Your program will have the address `http://localhost:5050`. This writes it into `OFFICE_FRAME_ORIGINS` in the file `.env`,
beside the address of the larger example programs, and starts the service with it:

```sh
sed -i.old 's|^OFFICE_FRAME_ORIGINS=.*|OFFICE_FRAME_ORIGINS=http://localhost:4000,http://localhost:5050|' .env && rm .env.old
docker compose up -d app
```

`docker compose restart app` is not enough: it goes on with the old settings.

**3. Make a key** for your program. It is only shown once; here the terminal remembers it for the next step. The warnings about an unencrypted database are right for the trial, where the
database is on the same computer.

```sh
account_id=$(docker compose exec -T app node dist/index.js create-account "My product")
key_result=$(docker compose exec -T app node dist/index.js create-key "$account_id" "My product's server" \
  accounts:manage,sessions:create,sessions:create_manager,documents:write,requests:write,requests:read,templates:write,webhooks:manage)
export SIGNING_API_KEY=$(printf '%s' "$key_result" | node -e 'console.log(JSON.parse(require("node:fs").readFileSync(0, "utf8")).plaintext)')
```

**4. Start the smallest program.** It is three files: [your program](../examples/first), the file that talks to the service, and the file for the browser.

```sh
mkdir -p ../my-software
cp examples/first/first.mjs examples/first/page.html examples/connect/osedocsign-frame.js connect/node/osedocsign.mjs ../my-software/
cd ../my-software
node first.mjs
```

Or with PHP:

```sh
mkdir -p ../my-software
cp examples/first/first.php examples/first/page.html examples/connect/osedocsign-frame.js connect/php/OsEdocsign.php ../my-software/
cd ../my-software
php -S localhost:5050 first.php
```

Or with Python (on Windows the last line is `python first.py`):

```sh
mkdir -p ../my-software
cp examples/first/first.py examples/first/page.html examples/connect/osedocsign-frame.js connect/python/osedocsign.py ../my-software/
cd ../my-software
python3 first.py
```

**5. Sign.** Open http://localhost:5050. Press **New document**, choose any PDF, name yourself as the person who signs, with any email address, and send it.
Open http://localhost:8025, where all emails of the trial arrive, and sign with the link. Back in your program, press **Fetch signed documents**:
the signed PDF is now in the folder `my-software`.

This is all that your server does:

<!-- examples/first/first.mjs: signing -->
```js
const signing = new Signing({ url: SIGNING_URL, key: SIGNING_API_KEY });
// In your software these two come from your own login, never from the browser.
const person = { id: 'user-1', name: 'Ann Example' }, customer = { id: 'customer-1', name: 'Example Ltd' };
```
<!-- examples/first/first.mjs: work -->
```js
const work = {
  '/signing-link': () => signing.link(person, customer),
  // Asks for what is signed, and saves each signed PDF beside this program.
  '/signed': async () => {
    const { data } = await signing.call('GET', '/v1/signature-requests?status=completed', { customer });
    for (const { id } of data) await writeFile(id + '.pdf', (await signing.files(id, customer)).sealed);
    return data.map(({ id, title }) => `${title}: ${id}.pdf`);
  },
};
```

And this is all that your page does:

<!-- examples/first/page.html: page -->
```js
async function ask(path) {
  const answer = await fetch(path, { method: 'POST' });
  if (!answer.ok) throw new Error('The program says why, in its terminal');
  return answer.json();
}
showSigning(document.querySelector('#signing'), () => ask('/signing-link'));
document.querySelector('#fetch').onclick = async () => {
  document.querySelector('#note').textContent = (await ask('/signed')).join(', ') || 'Nothing is signed yet.';
};
```

The same in [PHP](../examples/first/first.php) and [Python](../examples/first/first.py).

**What is different in your real software:**

| In this trial | On a server |
|---|---|
| The service is `http://localhost:3000`, or the port that you chose with `TRIAL_PORT`. Then give your program `SIGNING_URL=http://localhost:3100`, for example. | It has an https address of its own: [Set up the signing service](#1-set-up-the-signing-service). |
| You change `.env` and run `docker compose up -d app`. | `sudo osedocsign allow https://app.example.com` |
| You make the key with `docker compose exec`. | `sudo osedocsign product "My product"` |
| Whoever opens the page is Ann Example. | The person and the customer come [from your login](#2-ask-for-a-link-on-your-server). |
| You press a button to ask for results. | A webhook [tells your server](#4-get-the-results). |

The rest of this page explains each part and what else there is. The programs in the table above have the login, the buttons on a record and the webhook too.

## 1. Set up the signing service

Run one copy of the service for each product ([Running it](../README.md#running-it)), on its own address.
Use an address under the same domain as your software, for example `signing.example.com` for `app.example.com`.

On a server that was [set up with the script](../README.md#put-it-on-a-server) two commands do this step. The second one shows the key;
leave it out if you named your software while installing, because you have its key already:

```sh
sudo osedocsign allow https://app.example.com
sudo osedocsign product "My product"
```

This key opens the screens, stores PDFs, fetches finished files and registers webhooks. To send or cancel [without the screens](#without-the-screens)
or to make templates, make another key for the same product:

```sh
sudo osedocsign new-key "My product" \
  --scopes accounts:manage,sessions:create,sessions:create_manager,documents:write,requests:write,requests:read,templates:write,webhooks:manage
```

In the local trial, [the short way](#from-nothing-to-the-first-signed-document) has the commands. In any other installation do it as follows.

Say which address may show the screens: exactly what the browser shows for your software, with the port when there is one, and without a path. Several have a comma between them.
Write it into the file with the settings of the service and start the service again, with Docker by `docker compose up -d` and not by `restart`, which goes on with the old settings.

```sh
OFFICE_FRAME_ORIGINS=https://app.example.com
```

**When a grey face says "refused to connect" where the screens should be**, this setting is wrong. After a few seconds the browser file of step 3 puts a sentence in its place, with the address to add.

Make one account and one key for your product. The commands run where the service runs, with its settings. In the folder of an installation as in the
[production example](../README.md#production-deployment-example) that is:

```sh
account_id=$(docker compose --env-file .env.production -f compose.production.example.yaml exec -T app node dist/index.js create-account "My product")
docker compose --env-file .env.production -f compose.production.example.yaml exec -T app node dist/index.js create-key "$account_id" "My product's server" \
  accounts:manage,sessions:create,sessions:create_manager,documents:write,requests:write,requests:read,templates:write,webhooks:manage
```

In the local trial the same commands begin with `docker compose exec -T app`, and without any container with `node --env-file=.env`.
The answer is JSON, and the key is its `plaintext`. It is not shown again. The scopes of a key cannot be changed either: make a new one when you need more.

This key serves all your customers. Each customer gets an account of their own in the signing service, under the
id your software already has for that customer, and everything in an account is kept apart from every other account.
Your server names the customer on every call. A call without it is refused.

**Never send the key to a browser.** Whoever has it can open the documents of all your customers, so keep it where
you keep your other server secrets, and give it only the scopes it needs: `accounts:manage,sessions:create` is enough to open the
screens. Leave out `sessions:create_manager` if you never open sessions for managers, who see every document of their company.

Does only one company use your software? Then make the key without `accounts:manage` and leave the customer out of
every call. The key then works in that one account and nowhere else.

## 2. Ask for a link, on your server

Make the object once. Ask for a link each time the screens open, and send it to your page as JSON with `Cache-Control: no-store`.

```js
import { Signing, readWebhook } from './osedocsign.mjs';

const signing = new Signing({ url: 'https://signing.example.com', key: process.env.SIGNING_API_KEY });
const person = { id: 'user-42', name: 'Ann Example' }, customer = { id: 'customer-7', name: 'Customer Ltd' };
const { url } = await signing.link(person, customer, { metadata: { project: '17' } });
```
```php
require_once 'OsEdocsign.php';
use OsEdocsign\{Signing, SigningError};

$signing = new Signing('https://signing.example.com', getenv('SIGNING_API_KEY'));
[$person, $customer] = [['id' => 'user-42', 'name' => 'Ann Example'], ['id' => 'customer-7', 'name' => 'Customer Ltd']];
$url = $signing->link($person, $customer, ['metadata' => ['project' => '17']])['url'];
```
```python
import os
from osedocsign import Signing, read_webhook

signing = Signing("https://signing.example.com", os.environ["SIGNING_API_KEY"])
person, customer = {"id": "user-42", "name": "Ann Example"}, {"id": "customer-7", "name": "Customer Ltd"}
url = signing.link(person, customer, {"metadata": {"project": "17"}})["url"]
```

The first time for a customer, this also makes their account.

| Field | Meaning |
|---|---|
| `customer.id` | Your own id for the customer: 1 to 128 letters, numbers and `.` `_` `:` `-`. It must never change and never be given to another customer. |
| `customer.name` | Shown in the screens and printed on the certificate. Call `addCustomer` when the customer changes it. |
| `person.id` | Your own number or name for this user, as text (`"42"`, not `42`). It must never change and never be given to somebody else. Documents belong to this id, not to the email address. |
| `person.name`, `person.email` | Recorded with each document this person makes and sends. The email address can be left out or `null`. |
| `role` | `sender` (the normal choice) sees only their own documents and can use the templates of the account. `manager` sees all documents in the account, and makes and changes the templates. |
| `confirmEveryMinutes` | Optional, 5 to 60. The session ends by itself unless your server confirms it within this time. We recommend 15. See [Sessions](#sessions). |
| `start` | Optional. Opens the screens with one document ready to check and send. See [A button on your own record](#a-button-on-your-own-record). |
| `metadata` | Optional. Copied to each document made in this session and returned by the API, so you can match it to your own record. |

Take the customer and the person from your own login, **never** from what the browser sends, and check that they may use the
signing screens. The service believes what your server says. Protect this address like any other action in your
software, so that another website cannot make your user's browser call it. The example refuses requests whose
`Sec-Fetch-Site` header is not `same-origin`, and lets a request without this header through, because very old browsers do not send it. Your
framework's own protection against forged requests (CSRF) is fine too.

When something goes wrong, every call throws a `SigningError` with the `status`, the `code` (in PHP: `errorCode`) and the `issues` of the service, and never with the key in it.
Its message is one line for your log, for example `The signing service answered 403 insufficient_scope sessions:create_manager (request id …): This API key does not have the required scope.`
It has the fixed sentence of the service and the names of the wrong fields, and nothing about a person. The `issues` say more, for example which scope the key needs, but their sentences can have the name of somebody who signs, or words of the document: show them to the person who works on it, and do not log them.
Each request waits ten seconds at most, and 60 for an upload and for each finished file. A `timeout` that you give holds for all of them. With the code `no_answer` the call may have arrived all the same. A busy service is asked once more when that cannot do anything twice.

## 3. Show the screens, in your page

Copy [`osedocsign-frame.js`](../examples/connect/osedocsign-frame.js) into your software:

```js
import { showSigning } from './osedocsign-frame.js';

const screens = showSigning(document.querySelector('#signing'), async () => {
  const response = await fetch('/signing-link', { method: 'POST' }); // your own server
  if (!response.ok) throw new Error('No link');
  return response.json(); // { url }
});
// When the person leaves the page: screens.close();
```

If you write this part yourself:

- A link works **once** and for one minute. Get a new one each time the screens open. Do not store it, and do not put it in the page when the page is made.
- When a session ends, the frame sends your page the message `{ type: 'osedocsign:session-ended' }`. Check both `event.source` and `event.origin` before you act on it, then say so and offer a button that gets a new link.
- When a document was sent, the frame sends `{ type: 'osedocsign:sent', requestId: 'req_…' }`. Check it in the same way, and see [below](#a-button-on-your-own-record) what it is good for.
- If your page has a Content-Security-Policy, add the signing address **and `blob:`** to `frame-src`, for example
  `frame-src https://signing.example.com blob:`. Without `blob:` the screens open, but Firefox and Safari silently
  refuse to save the finished files. Chrome does not show the problem, so test a download in Firefox too.
- Your own page should not be frameable by others: send `Content-Security-Policy: frame-ancestors 'none'`.

You can also open the link in a new tab instead of a frame. `OFFICE_FRAME_ORIGINS` is not needed then.

## 4. Get the results

**On your own computer no webhook can arrive**, because the service only calls public https addresses. It refuses others, such as `http://localhost:5050`.
Leave the webhook out there and ask instead. Your `metadata` is in the answer:

```js
const { data } = await signing.call('GET', '/v1/signature-requests?status=completed', { customer });
```
```php
$data = $signing->call('GET', '/v1/signature-requests?status=completed', $customer)['data'];
```
```python
data = signing.call("GET", "/v1/signature-requests?status=completed", customer)["data"]
```

The newest come first, 25 at a time: add `&limit=100`, and with `&cursor=` the `nextCursor` of the answer for the next ones. `files(id, customer)` fetches the files of one.

The service calls your server when a request was completed, declined, cancelled or has expired. For that, give the object a public https address of
your software with `{customer}` in it. The key needs the scope `webhooks:manage`, and `requests:read` to fetch the files.

<!-- examples/connect/server.mjs: signing -->
```js
const secrets = new Map(); // Stands for your own database: a list for each customer.
const webhook = publicUrl && {
  url: publicUrl + '/signing-webhook/{customer}',
  secrets: customerId => secrets.get(customerId) ?? [],
  save: (customerId, secret) => secrets.set(customerId, [...secrets.get(customerId) ?? [], secret]),
};
const signing = new Signing({ url: signingUrl, key: apiKey, webhook });
```
<!-- examples/connect/server.php: signing -->
```php
$webhook = $publicUrl ? [
    'url' => $publicUrl . '/signing-webhook/{customer}',
    'secrets' => fn (string $customerId) => stored("secrets of $customerId") ?? [],
    'save' => fn (string $customerId, #[SensitiveParameter] string $secret) => stored("secrets of $customerId", fn ($earlier) => [...$earlier ?? [], $secret]),
] : null;
$signing = new Signing($signingUrl, (string) getenv('SIGNING_API_KEY'), $webhook);
```
<!-- examples/connect/server.py: signing -->
```python
saved = {}  # Stands for your own database: a list for each customer.
webhook = {
    "url": f"{public_url}/signing-webhook/{{customer}}",
    "secrets": lambda customer_id: saved.get(customer_id, []),
    "save": lambda customer_id, secret: saved.setdefault(customer_id, []).append(secret),
} if public_url else None
signing = Signing(signing_url, os.environ.get("SIGNING_API_KEY"), webhook)
```

In PHP, `stored($name, $change)` stands for your database: it returns what is saved under a name, and saves what `$change` makes of it, while others wait.

Every customer then gets a webhook at the next link, also the ones you have already. Each has a secret of its own, which the service shows only once:
**save it in your database** and keep the earlier ones too. One process registers one webhook for a customer. When two processes make the same
new customer at the same moment, there can be two: both work, and every event comes twice with the same `id`. If a webhook cannot be registered, the link fails with that error,
on purpose: otherwise nobody would notice that no webhook ever comes. 403 `insufficient_scope webhooks:manage` means that the key does not have this scope.

If your software lost all secrets of a customer, the next link gives the webhook a new one. Until then it answers 400, and the service sends each
event again for almost three days. If that took longer, ask with `request(id, customer)` for the documents that you still wait for.

**When the address changes**, let both addresses work for three days, because the old one still gets what was waiting. Give the object the new address,
and call `addCustomer` once for every customer: that registers it. Later find the old one with `call('GET', '/v1/webhook-endpoints', …)` and remove it with
`call('DELETE', '/v1/webhook-endpoints/…', …)`. In between, every event comes to both, with the same `id`.
With a key for one single account, register the new one with `call('POST', '/v1/webhook-endpoints', …)`, and save the `secret` of the answer.

With a key for one single account, leave `{customer}` out of the address. The customer's id in `secrets` and `save` is then an empty text.

At that address, check the webhook, **save the event and answer**. The service waits only ten seconds, so do not fetch the files yet:

<!-- examples/connect/server.mjs: webhook -->
```js
const event = readWebhook(req.headers, await readBody(req), secrets.get(customerId) ?? []);
if (event.type === 'request.completed') await saveEvent(event, customerId); // in your database, by event.id
```
<!-- examples/connect/server.php: webhook -->
```php
http_response_code(500); // First of all: PHP can answer 200 after an error, and then the service thinks that you have the event.
$body = file_get_contents('php://input', length: 1_000_001);
if (strlen($body) > 1_000_000) { // strangers can call this address too
    http_response_code(413);
    return;
}
$event = Signing::readWebhook(getallheaders(), $body, stored("secrets of $customerId") ?? []);
if ($event['type'] === 'request.completed') {
    save_event($event, $customerId, $signedFolder); // in your database, by $event['id']
}
http_response_code(204); // Only now.
```
<!-- examples/connect/server.py: webhook -->
```python
event = read_webhook(headers, raw_body, saved.get(customer_id, []))
if event["type"] == "request.completed":
    save_event(event, customer_id)  # in your database, by event["id"]
```

Then a job of your own fetches the signed PDF for every event that you saved, and marks it as done. In PHP, let cron start a small script for it every minute.
When it fails, wait longer before each new try, up to an hour, and after three days mark the event as failed and tell somebody: a service that is asked too often answers 429.
Keep the PDFs where only your software can read them. The example programs use the folder `SIGNED_FOLDER`, or a private one in the home folder.

<!-- examples/connect/server.mjs: fetch -->
```js
const { sealed } = await signing.files(requestId, { id: customerId });
```
<!-- examples/connect/server.php: fetch -->
```php
$sealed = $signing->files($requestId, ['id' => $customerId])['sealed'];
```
<!-- examples/connect/server.py: fetch -->
```python
sealed = signing.files(request_id, {"id": customer_id})["sealed"]
```

- `readWebhook` needs the body **exactly as it arrived**, before your framework reads it as JSON. It throws when the signature is wrong or the webhook
  is older than five minutes. Answer 400 then.
- Strangers can call this address too. Read at most 1 MB and answer 413 to more, and answer 400 to a `Content-Length` that is no number. Most web servers and frameworks
  have a setting for this. Without one, do it like `readBody` in the Node program and `do_POST` in the Python program.
- Answer with 204 **only when the event is saved**. When that failed, answer 500, and never show the error itself: the service then sends the event again.
- An event can come twice and in another order. Save it under its `id`, and it is handled once.
- `metadata` is what you gave with the link or the document. Use it to find your own record, for this customer only.
- To ask instead of waiting, call `request(id, customer)`.

## Without the screens

Your software can also send a document by itself. First store the PDF, then send it:

```js
const { id: documentId } = await signing.uploadDocument(pdf, customer, 'order-17.pdf');
const request = await signing.createAndSend(
  { documentId, title: 'Order 17', senderName: 'Customer Ltd', metadata: { record: 'order-17' },
    senderConfirmation: { version: '2026-12-31.v1', accepted: true, confirmedBy: 'Ann Example' } },
  [{ key: 'buyer', name: 'Ben Example', email: 'ben@example.com', order: 1 }],
  customer, 'order-17');
```

- The last value is the idempotency key. Use the id of your record: trying again then makes no second document, for 30 days. Use a new key to send again on purpose, also
  after you cancelled the first one.
- `senderConfirmation` says that a person on your side has read a statement about this document and agreed. Show them its text, which is in `/openapi.json`.
- With `template: { reference: 'lease' }` instead of `documentId`, the people are `{ role, name, email }`, and `values` fills in the blanks.
- `void(id, reason, customer)` cancels a request.
- `remindEveryDays: 3` beside the `title` reminds people who have not signed, as [in the screens](#a-button-on-your-own-record).

Python writes the same names as `create_and_send`. `call` reaches everything else in the [HTTP API](../README.md#http-api).

## Templates

A document that is sent again and again can be set up once, with the places where people sign. Managers do this in the
screens under **Templates**, or with **Save as template** on a draft. Everybody else then chooses it under **New document**
and only says who signs. What changes from one document to the next, for example an address or a rent, can be a blank in the
template: the sender fills it in on the screen, and it is printed on the PDF. This works without a new key or any change in your software.

Your server can also make [templates](../README.md#templates), for example for each new customer, as the example programs do. That needs the
scope `templates:write`. Give each template a `reference`, so that you can name it in the same way for every customer.

## One letter to many people

Under **Send to many** people send one template to everybody in a table, for example a yearly letter to all tenants. This works without any change in
your software too. To do the same from your server, or to be told when such a table is through, see
[One template to many people](../README.md#one-template-to-many-people).

Ending somebody's sessions does not stop what they have already sent off, because most software ends sessions at every sign-out.
When somebody loses access while a table is going out, a manager can stop it in the screens, and your server with a key that has
`requests:write`: `POST /v1/batches/{batchId}/stop`. Revoking the key stops everything that was sent with it.

## A button on your own record

Your software already knows who the tenant is and what the rent is. With a button **Send for signing** on a record, the
screens open with that document finished. The person looks at it, confirms and sends. They type nothing that your software
already knows, and nothing is ever sent without them.

Give `start` in the third value of `link`. It names one document, in one of two ways.

**From a template.** Name the template by its `reference` and give what the record knows. This needs no more scopes than before.

```json
{ "metadata": { "record": "flat-4" },
  "start": { "template": { "reference": "lease" },
             "people": [{ "role": "tenant", "name": "Ben Example", "email": "ben@example.com" }],
             "values": { "address": "4 Main Street", "first_day": "2027-02-01", "rent": "950.00" } } }
```

**A PDF that your software made.** Store it first with `uploadDocument`, and name it. The key needs the scope `documents:write`.

```json
{ "metadata": { "record": "order-17" },
  "start": { "documentId": "doc_…", "title": "Order 17",
             "signers": [{ "key": "buyer", "name": "Ben Example", "email": "ben@example.com", "order": 1 }],
             "placement": { "mode": "fields", "fields": [{ "signer": "buyer", "type": "signature", "page": 1, "x": 60, "y": 600, "width": 220, "height": 50 }] } } }
```

| Field of `start` | Meaning |
|---|---|
| `template` | `id` or `reference`. The newest version, unless you name a `version`. |
| `people` | One for each `role`, with `name` and `email`. Leave out what you do not know. Each can have up to 300 characters. |
| `values` | The texts for the blanks, by their key. A date is `2027-01-31`, an amount is `1250.50`. |
| `documentId` | A PDF that your server uploaded, or one that this same person uploaded in the screens. |
| `signers` | Everybody who signs, complete, or nobody at all: then the person says who signs. |
| `placement` | Where they sign, and what they fill in themselves. Without it, a page for the signatures is added at the end. Positions are in points (72 to an inch), counted from the top left corner of the page. |
| `title`, `message`, `expiresInDays`, `senderName` | Optional, but a PDF needs its `title`. `senderName` is the name of the account when you leave it out. |
| `remindEveryDays` | Reminds people who have not signed every so many days (1 to 30), at most 5 times. Without it, as the template says, and otherwise never. The person sees it before sending and can change it. |

**What happens when something is wrong.** A mistake in your software is refused at once, and `issues` in the answer has the path, for
example `start.values.rent`: a template or PDF that does not exist, a role or blank the template does not have, or a date or
amount in another format.

With a **template**, what is missing or does not fit in `people` and `values` is not refused. The form opens with what you gave, and marks
the first place that needs attention. With **your own PDF** it is refused: everybody in `signers` needs a name and a right email address, and otherwise the link fails
with `start.signers.0.email`, for example. So when your record has no address yet, leave `signers` and `placement` out, and the person fills it in on the screen.

**Pressing the button again** finds the document that was made before, for the same person, the same `start` and the same
`metadata`. A draft opens again, also after it was corrected. When it was sent, the screens show where it stands and offer to make another one. This
works for 30 days. If anything in `start` or `metadata` is different, or the template has a new version, it is another document.
So put the id of your record in `metadata`, and nothing that changes each time, such as the time of day.

**A colleague who presses the button** makes a second document, because the first one belongs to somebody else. Save in your record that it was sent, and show that instead of the button.

**Your own PDF:** keep the `documentId` with your record and use it again. Most programs write the time into each PDF they make, so a
PDF that is made again is a new document, and pressing the button again would make a second draft.

The example programs have both buttons.

Check on your server that this person may use this record, and give each button its own address there. In the page, the button
calls `showSigning` with that address. The fourth argument is called when a document was sent:

```js
showSigning(container, () => fetch('/records/17/signing-link', { method: 'POST' }).then(response => response.json()), {}, requestId => {
  note.textContent = 'Sent.';
});
```

That call is only a hint for the person in front of the screen. A browser can be closed too early, and whoever uses it can change what it
says. Your server learns what really happened from the [webhook](#4-get-the-results) or the API, where the request has
your `metadata`. Once your record knows that the document was sent or signed, show that instead of the button.

What you put into `start` waits in the signing service and is erased when the draft is made or the session is ended. From a link that
nobody opened, or a session that was only left open, it is gone after about a day.
It is never in the link and never in a log. The PDF and the draft itself stay, as with every other document.

## Sessions

- A session ends after 30 minutes without use and after 8 hours in any case.
- When somebody signs out of your software, leaves the company or loses access, end their sessions at once:
  `call('POST', '/v1/office-sessions/end', …)` with the customer and `{"personId":"user-42"}`. Opening a link in another role does this for the
  earlier role by itself, but until then the old one goes on, so call it as well when you take the manager role away.
- Revoking the key ends every session opened with it, for all customers.
- Does your software have no moment at which it notices that somebody lost access? Then let open screens end by themselves, as below.
- The frame uses no cookies, so it also works where browsers block third-party cookies. It keeps no names,
  documents or passwords in the browser, only the positions of boxes that are not saved yet, until the tab is
  closed. Loading the page again needs a new link, which the browser file above asks for.

### Screens that end by themselves

Give `confirmEveryMinutes: 15` with the link. The open page then asks **your server** every five minutes, your server checks that this
person may still use the screens, and only then confirms it. Without a confirmation the session ends after at most 15 minutes,
and every further call is refused. What is on the screen at that moment stays readable until the page is used again, unless your page removes it, as the browser file does.

```js
showSigning(container, getLink, {}, () => {}, { confirmEveryMinutes: 15, keepOpen: () => fetch('/signing-open', { method: 'POST' }) });
```

Behind `/signing-open`, answer 401 or 403 when the person is signed out or lost access: the browser file then removes the screens at once.
Otherwise confirm:

<!-- examples/connect/server.mjs: open -->
```js
return signing.call('POST', '/v1/office-sessions/confirm', { customer, body: { personId: person.id, role } });
```
<!-- examples/connect/server.php: open -->
```php
return $signing->call('POST', '/v1/office-sessions/confirm', $customer, ['personId' => $person['id'], 'role' => $role]);
```
<!-- examples/connect/server.py: open -->
```python
return signing.call("POST", "/v1/office-sessions/confirm", customer, {"personId": person["id"], "role": role})
```

- Take the person and the role from your login **now**, not from when the link was made: a manager who became a sender is then not confirmed as a manager. Protect the address like the one for the link.
- The answer is `{"confirmed":1}`, the number of open sessions that go on. It is `0` when there is none, and a session that ended never comes back: the person opens the screens again.
- Only sessions that were made with the same key are confirmed. After you change the key, people open the screens once more.
- A computer that was asleep for longer than that also has to open the screens again. Saved documents stay, and so do boxes that were placed but not saved, until the tab is closed.
- Confirmations have a limit of their own: 600 each minute for a customer and 1200 for a key.

## When the name of a customer changes

Send the new name once, with the id that you already use for them. In the call for the account there is no customer beside it:

```js
await signing.call('PUT', '/v1/accounts/customer-7', { body: { name: 'New Name Ltd' } });
```

The certificates of everything that is sent from then on have the new name. What was sent before keeps the old one, because that is what people signed.
The emails and pages show the name that each document was sent with (`senderName`). In the office screens people see it before they send and can change it;
if your software sends by itself, or opens the screens with a `start`, give it the new name there too.

## When a customer leaves

Your server needs the scope `accounts:manage` for this, and nobody can do it in the office screens.

**1. Stop your own jobs for this customer first**: whatever sends documents, opens screens or repeats failed calls.

**2. Close the account.**

```js
const account = await signing.call('POST', '/v1/accounts/customer-7/close', { body: { requests: 'finish' } });
```

Keep `account.id` in your database. After an erase it is the only way to find what is left of the account.

From this moment nothing new begins: every call that makes or sends something answers 409 `account_closed`, also the one that usually makes an account when it is
first needed. Office screens are closed, nobody can sign in, tables to many people stop, and there are no more reminders. You decide about documents that are out for signing:

- `finish`: people can still sign them until their own end date, and the next person in turn is still invited.
- `cancel`: all of them are cancelled. The links stop working at once, and within minutes everybody who got an invitation is told by email, as for every cancelled document.
  A document that everybody has signed already is still finished. To change from `finish` to `cancel`, close the account again.

Finished files stay available through the links that people received, for the 90 days they were promised. Your webhooks for this customer still arrive, and your server can read everything.
`POST /v1/accounts/customer-7/reopen` opens the account again. What was cancelled, stopped or signed out stays so, and `cancelled` in the answer says how many documents that were. After the answer nothing more is cancelled.

**3. Fetch what you or your customer have to keep.** The calls for reading are enough, each with the customer beside it. Your key needs `requests:read`, and for the templates
`templates:read` and `documents:read`, which the usual key of a product does not have:

- `GET /v1/signature-requests?limit=100`, and with `cursor` the next pages: every document with its people, answers and hashes.
- `GET /v1/signature-requests/{id}/files/{file}` for `sealed`, `certificate` and `proof` of the finished ones, and for `original` and `presented`.
- `GET /v1/signature-requests/{id}/evidence`: what happened, and when.
- `GET /v1/templates`, `GET /v1/templates/{id}` and `GET /v1/documents/{documentId}/file`: the templates and their PDFs.

Keep the proof keys of the service (`/.well-known/esign-proof-keys.json`) with them, so that the files can be [checked](../README.md#verify-completed-files) later without the service.

**4. Erase the account**, with its id and its name once more, so that a mix-up erases nobody:

```js
const { eraseAt } = await signing.call('POST', '/v1/accounts/customer-7/erase', { body: { accountId, name: 'Customer Ltd' } });
```

It is refused while documents are still out for signing. Otherwise it happens 30 days later, or after the number of days that the operator has set, which is at least 7. It also waits for the end of the last
download link that somebody was promised; with `endFileLinks: true` it does not. Asking again never makes it later. Until `eraseAt` you can still open the account, and then nothing is erased.

Once the account is closed, `GET /v1/accounts/customer-7` shows what would go: how many documents were sent (`documents`), how many of them are `finished` and still `open`,
when the last one was sent (`lastSentAt`), and until when people were promised their links (`fileLinksUntil`). `cancelled` is how many were cancelled because you closed it. While the account is open, these are `null`. In an account with very many documents these numbers can be a few minutes old.

When the time has come, everything of this customer is erased: documents, certificates, evidence, templates, logo, people, tables, webhooks and whatever waits to be sent. From the first moment of that
no email and no webhook goes out any more, and it cannot be taken back. Only one row stays, without anything about a person: the id of the account, when and by which key it was closed and erased, and the number of documents.
`GET /v1/accounts/{accountId}`, with the id you kept, answers with it: `status` is then `erased`. There is no webhook for it.

**Your own id for the customer is erased too**, because it can be a name or an email address. So the same id makes a new, empty account when it is used again. That is right when
a customer comes back. When a forgotten job does it, documents are sent in an account that nobody looks at; this is why your jobs stop first.

Backups of the signing service still have the customer until they run out: see [Erase a customer](operators.md#erase-a-customer).

## The logo and colour of your customer

Each customer can have a logo and one colour, which their signers see on the pages and in the emails. Give your key the
scope `look:manage` too, and send both from your server whenever they change:

```js
await signing.call('PUT', '/v1/account/look', { customer, body: { accentColor: '#174a80' } });
await signing.call('PUT', '/v1/account/look/logo', { customer, body: png }); // the PNG file as bytes
```

In PHP and Python the values stand one after another: method, path, customer, body.

The logo is a PNG of at most 200 kB and 600 by 200 pixels. Only send a logo that your customer chose and may use. A picture that cannot be used is
refused with a sentence that you can show them. See [Logo and colour](../README.md#logo-and-colour).

## The language of the people who sign

When the operator has switched on other languages, `PUT /v1/account/language` with `{"language": "pl"}` and the scope `look:manage` sets the one
that all later requests of a customer use. If your software knows the language of each person, say it with `"language": "pl"` beside their name when it makes the request through
the API. The rows of a batch take it in the same way. For a single document the office screens and their `start` do not take a language for one person yet, so there the one of the customer counts. See [Languages](../README.md#languages).

If your software signs on a page of its own, show the words of `consent` and both `notes` of the signing view, and send its `language` and the `wordsSha256` of its `consent` back in `consent` with the `version`. For English there are no notes, no `language` and no `wordsSha256`.

## Another language

[`cases.json`](../connect/cases.json) lists what the files above do. To open the screens, two calls are enough. In the local trial the address is `http://localhost:3000`:

```sh
curl -X POST https://signing.example.com/v1/office-sessions \
  -H "Authorization: Bearer $SIGNING_API_KEY" -H "X-Signing-Account: customer-7" -H "Content-Type: application/json" \
  -d '{"person":{"id":"user-42","name":"Ann Example","email":"ann@example.com"},"role":"sender","metadata":{"project":"17"}}'
```

The answer is `{"url":"https://signing.example.com/office#c=…","expiresAt":"…"}`. If it is 404 `account_unknown`, make the customer's
account with `PUT /v1/accounts/customer-7` and `{"name":"Customer Ltd"}`, without the header `X-Signing-Account`, and ask again.

## Before you go live

- [ ] The key is only on your server, and each customer has their own id.
- [ ] The customer, person and role come from your login, and a signed-out visitor gets no link.
- [ ] Both your software and the signing service use https.
- [ ] `OFFICE_FRAME_ORIGINS` lists only your own addresses.
- [ ] A finished file can be downloaded from inside your page in Chrome, Firefox and Safari.
- [ ] A "Send for signing" button checks that this person may use this record, and pressing it twice shows one document.
- [ ] The webhook secrets are saved in your database, and a webhook without a right signature gets the answer 400.
- [ ] Sessions are ended when somebody signs out or loses access, or they end by themselves with `confirmEveryMinutes`.
- [ ] You know what your software does [when a customer leaves](#when-a-customer-leaves).
- [ ] You have read [what is not included](../README.md#not-included-and-not-tested) and tried the whole journey with disposable documents.
