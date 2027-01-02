# Connect your software

Your users stay in your software. They choose a sidebar item, the signing screens open inside your page,
and they can send documents without another account or password.

Your software signs people in, as it does now. When somebody opens the screens, **your server** asks the
signing service for a link for that person, and your page shows the link in a frame.

There is a [working example](../examples/connect): one small server, one page and one browser file you can copy.

## 1. Set up the signing service

Run one copy of the service for each product ([Running it](../README.md#running-it)), on its own address.
Use an address under the same domain as your software, for example `signing.example.com` for `app.example.com`.

Say which address may show the screens. Without this setting no other website can.

```sh
OFFICE_FRAME_ORIGINS=https://app.example.com
```

Make one account for each of your customers, and a key for your server:

```sh
node dist/index.js create-account "Customer Ltd"
node dist/index.js create-key ACCOUNT_ID "Office screens" sessions:create
```

Everything in an account is kept apart from every other account. Keep the account's key with that customer's
record on your server. **Never send a key to a browser.** Add the scope `sessions:create_manager` only if you
want to open sessions for managers, who see every document in the account.

## 2. Ask for a link, on your server

```sh
curl -X POST https://signing.example.com/v1/office-sessions \
  -H "Authorization: Bearer $SIGNING_API_KEY" -H "Content-Type: application/json" \
  -d '{"person":{"id":"user-42","name":"Ann Example","email":"ann@example.com"},"role":"sender","metadata":{"project":"17"}}'
```

The answer is `{"url":"https://signing.example.com/office#c=…","expiresAt":"…"}`.

| Field | Meaning |
|---|---|
| `person.id` | Your own number or name for this user, as text (`"42"`, not `42`). It must never change and never be given to somebody else. Documents belong to this id, not to the email address. |
| `person.name`, `person.email` | Recorded with each document this person makes and sends. |
| `role` | `sender` (the normal choice) sees only their own documents. `manager` sees all documents in the account. |
| `metadata` | Optional. Copied to each document made in this session and returned by the API, so you can match it to your own record. |

Take the person from your own login, **never** from what the browser sends, and check that they may use the
signing screens. The service believes what your server says. Protect this address like any other action in your
software, so that another website cannot make your user's browser call it. The example refuses requests whose
`Sec-Fetch-Site` header is not `same-origin`; your framework's own protection against forged requests (CSRF) is fine too.

In PHP:

```php
$ch = curl_init('https://signing.example.com/v1/office-sessions');
curl_setopt_array($ch, [
    CURLOPT_POST => true,
    CURLOPT_RETURNTRANSFER => true,
    CURLOPT_TIMEOUT => 10,
    CURLOPT_HTTPHEADER => ['Authorization: Bearer ' . getenv('SIGNING_API_KEY'), 'Content-Type: application/json'],
    CURLOPT_POSTFIELDS => json_encode(['person' => ['id' => (string) $user->id, 'name' => $user->name, 'email' => $user->email], 'role' => 'sender']),
]);
$answer = curl_exec($ch);
if (curl_getinfo($ch, CURLINFO_RESPONSE_CODE) !== 201) { http_response_code(502); exit; }
header('Content-Type: application/json');
header('Cache-Control: no-store');
echo json_encode(['url' => json_decode($answer)->url]);
```

In Python:

```python
import json, os, urllib.request

def signing_link(user):
    body = {"person": {"id": str(user.id), "name": user.name, "email": user.email}, "role": "sender"}
    request = urllib.request.Request(
        "https://signing.example.com/v1/office-sessions", json.dumps(body).encode(), method="POST",
        headers={"Authorization": "Bearer " + os.environ["SIGNING_API_KEY"], "Content-Type": "application/json"})
    with urllib.request.urlopen(request, timeout=10) as answer:
        return json.load(answer)["url"]
```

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
- If your page has a Content-Security-Policy, add the signing address **and `blob:`** to `frame-src`, for example
  `frame-src https://signing.example.com blob:`. Without `blob:` the screens open, but Firefox and Safari silently
  refuse to save the finished files. Chrome does not show the problem, so test a download in Firefox too.
- Your own page should not be frameable by others: send `Content-Security-Policy: frame-ancestors 'none'`.

You can also open the link in a new tab instead of a frame. `OFFICE_FRAME_ORIGINS` is not needed then.

## 4. Get the results

Register a [webhook](../README.md#webhooks) for `request.completed` to be told when everybody has signed, then
download the files with a key that has `requests:read`. The request record holds your `metadata`. The evidence
list (`GET /v1/signature-requests/{requestId}/evidence`) names the `person` who made and sent it.

To fill and send documents without anybody using the screens, call the [HTTP API](../README.md#http-api) directly.

## Sessions

- A session ends after 30 minutes without use and after 8 hours in any case.
- When somebody signs out of your software, leaves the company or loses access, end their sessions at once:
  `POST /v1/office-sessions/end` with `{"personId":"user-42"}`. Opening a link in another role does this for the
  earlier role by itself, but until then the old one goes on, so call it as well when you take the manager role away.
- Revoking the key ends every session opened with it.
- The frame uses no cookies, so it also works where browsers block third-party cookies. It keeps no names,
  documents or passwords in the browser, only the positions of boxes that are not saved yet, until the tab is
  closed. Loading the page again needs a new link, which the browser file above asks for.

## Before you go live

- [ ] The key is only on your server, and each customer has their own account and key.
- [ ] The person and role come from your login, and a signed-out visitor gets no link.
- [ ] Both your software and the signing service use https.
- [ ] `OFFICE_FRAME_ORIGINS` lists only your own addresses.
- [ ] A finished file can be downloaded from inside your page in Chrome, Firefox and Safari.
- [ ] Sessions are ended when somebody signs out or loses access.
- [ ] You have read [what is not included](../README.md#not-included-and-not-tested) and tried the whole journey with disposable documents.
