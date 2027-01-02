"""
Connects your software to OS-EDOCSIGN. Copy this file. It needs Python 3.11 or newer and no packages.
Use it on your server only: the key must never reach a browser.

    from osedocsign import Signing, read_webhook
    signing = Signing("https://signing.example.com", os.environ["SIGNING_API_KEY"])
    url = signing.link({"id": "user-42", "name": "Ann Example"}, {"id": "customer-7", "name": "Customer Ltd"})["url"]

`customer` is the company that the person works in: your own permanent id for it, and its name. Leave it out when your
key belongs to one single account. Every call that goes wrong raises a SigningError.
The calls wait for their answer. From async code: await asyncio.to_thread(signing.link, person, customer)
"""
import base64
import hashlib
import hmac
import http.client
import json
import queue
import re
import threading
import time
import urllib.error
import urllib.request
from urllib.parse import quote

# The ends of a request. With a webhook address set, your server hears about these.
ENDS = ["request.completed", "request.declined", "request.voided", "request.expired", "request.completion_failed"]
# A longer Retry-After is not waited for. The error tells you, and you try again later.
LONGEST_WAIT = 10


class SigningError(Exception):
    """`status` is 0 when no usable answer came. `issues` can hold names of people, so they are not in the message."""

    def __init__(self, message, code, status=0, issues=(), request_id=None, retry_after=None):
        super().__init__(message)
        self.code, self.status, self.issues = code, status, list(issues)
        self.request_id, self.retry_after = request_id, retry_after


class Signing:
    def __init__(self, url, key, webhook=None, timeout=None):
        """
        `timeout` is the longest time for one call, in seconds. Normally 10, and 60 for an upload and for each finished file.
        `webhook` is optional. Every customer then gets a webhook at the address webhook["url"], in which {customer} stands
        for the customer's id, with a secret of its own. The service shows a secret only once, so your software keeps them:
            webhook = {"url": "https://app.example.com/signing-webhook/{customer}",
                       "secrets": lambda customer_id: [...],  # all that you saved for this customer, or an empty list
                       "save": save}                          # save(customer_id, secret) adds it, and keeps the earlier ones
        When your key belongs to one single account and you leave out the customer, leave {customer} out of the address too. The customer's id is then an empty text.
        When a webhook cannot be registered, the link fails with that error, on purpose: otherwise nobody would notice that no
        webhook ever comes. The error 403 `insufficient_scope` then means that the key has no `webhooks:manage`.
        Two processes that make a customer at the same moment can register two webhooks. Every event then comes twice, with the same id.
        """
        # The key travels with every call, so nothing but https is good enough, except on your own computer.
        if not _fits(url, r"(https://[^\s/@?#\\]+|http://(localhost|127\.0\.0\.1|\[::1\])(:[0-9]+)?)/?"):
            raise _wrong_input("The address of the signing service must be like https://signing.example.com")
        # A line break at the end is a common mistake, and Python would print the whole key in its own error.
        if not _fits(key, r"[\x21-\x7e]+"):
            raise _wrong_input("The API key is missing, or has a space or a line break in it")
        self._url, self._key, self._webhook, self._timeout = url.rstrip("/"), key, webhook, timeout
        self._turns = {}
        # A proxy of your network is used, but never for the service on your own computer.
        direct = [urllib.request.ProxyHandler({})] if url.startswith("http:") else []
        self._opener = urllib.request.build_opener(_NoRedirect, _HttpHandler, _HttpsHandler, *direct)

    def link(self, person, customer=None, more=None):
        """
        A link that opens the signing screens for this person, once and within a minute: {"url", "expiresAt"}.
        `more` can have "role", "metadata", "start" and "confirmEveryMinutes", as the guide explains.
        """
        link = self._with_account(customer, lambda: self.call("POST", "/v1/office-sessions", customer, {**(more or {}), "person": person}))
        if not isinstance(link, dict) or not link.get("url"):
            raise _unexpected()
        return link

    def upload_document(self, pdf, customer=None, filename="document.pdf"):
        """Stores a PDF that your software made, as bytes. Keep the "id" of the answer. The same PDF with the same name is stored once.
        It can take 60 seconds, or your `timeout`."""
        if not isinstance(pdf, bytes):
            raise _wrong_input("The PDF must be bytes")
        key = hashlib.sha256(filename.encode() + b"\0" + pdf).hexdigest()
        return self._with_account(customer, lambda: self.call("POST", "/v1/documents?filename=" + quote(filename, safe=""), customer, pdf, key))

    def create_and_send(self, document, signers, customer, idempotency_key):
        """
        Sends a document without the screens. `document` has "documentId" or "template", "title", "senderName" and "senderConfirmation",
        and `signers` are the people: {"key", "name", "email", "order"}, or {"role", "name", "email"} for a template.
        With the same `idempotency_key`, for example the id of your record, a request is made once, also when you try again.
        This works for 30 days. To send again on purpose, also after you cancelled it, give a new key.
        """
        if not idempotency_key:
            raise _wrong_input("create_and_send needs an idempotency key")
        template = "template" in document
        path, people = ("/v1/signature-requests/from-template", "people") if template else ("/v1/signature-requests", "signers")
        return self._with_account(customer, lambda: self.call("POST", path, customer, {**document, people: signers}, idempotency_key))

    def request(self, id, customer=None):
        """Where a request stands: "status", "signers", your "metadata" and more."""
        return self.call("GET", _request_path(id), customer)

    def files(self, id, customer=None):
        """The finished files as bytes: {"sealed", "certificate", "proof"}. "sealed" is the signed PDF. Error `not_ready` before everybody signed.
        Each of them can take 60 seconds, or your `timeout`."""
        files = {name: self._send("GET", f"{_request_path(id)}/files/{name}", customer) for name in ("sealed", "certificate", "proof")}
        request = self.request(id, customer)
        hashes = request.get("hashes") if isinstance(request, dict) else None
        for name, file in files.items():
            if hashlib.sha256(file).hexdigest() != (hashes or {}).get(name):
                raise SigningError("A file arrived damaged: " + name, "file_damaged")
        return files

    def void(self, id, reason, customer=None):
        """Cancels a request that is not finished. The people who were invited get the reason by email."""
        return self.call("POST", _request_path(id) + "/void", customer, {"reason": reason})

    def add_customer(self, customer):
        """
        Makes the customer's account, or changes its name, and registers the webhook when it is missing.
        The first `link`, `upload_document` or `create_and_send` for a customer does this by itself.
        """
        if not customer.get("name"):
            raise _wrong_input('The name of the customer is needed to make its account: {"id": ..., "name": ...}')
        self.call("PUT", "/v1/accounts/" + quote(_customer_id(customer), safe=""), body={"name": customer["name"]})
        if self._webhook:
            self._register_webhook(customer)

    def _register_webhook(self, customer):
        id = self._webhook_id(customer)
        # One at a time for a customer: two first links at the same moment would otherwise register two.
        with self._turns.setdefault(id, threading.Lock()):
            self._register_now(id, customer)

    def _register_now(self, id, customer):
        url = self._webhook["url"].replace("{customer}", quote(id, safe=""))
        old = [endpoint for endpoint in self.call("GET", "/v1/webhook-endpoints", customer) if endpoint["url"] == url]
        if old and self._webhook["secrets"](id):
            return
        # Registered before, but its secret was never saved, so nobody can check what it sends. With a new secret it still sends what is waiting.
        for endpoint in old:
            made = self.call("POST", f"/v1/webhook-endpoints/{endpoint['id']}/rotate-secret", customer, {"revokePrevious": True})
            self._webhook["save"](id, made["secret"])
        if not old:
            made = self.call("POST", "/v1/webhook-endpoints", customer, {"url": url, "events": ENDS})
            self._webhook["save"](id, made["secret"])

    def _webhook_id(self, customer):
        """What "secrets" and "save" get. An address that fits no customer, or the same one for all, would fail without anybody noticing."""
        if ("{customer}" in self._webhook["url"]) != (customer is not None):
            raise _wrong_input("The address of the webhook needs {customer} in it when you name a customer, and must not have it when you name none")
        return "" if customer is None else _customer_id(customer)

    def call(self, method, path, customer=None, body=None, idempotency_key=None):
        """Any other call of the HTTP API. `body` is sent as JSON, or as it is when it is bytes: a PDF, or a PNG for a logo."""
        content = self._send(method, path, customer, body, idempotency_key)
        if not content:
            return None
        try:
            answer = json.loads(content)
        except ValueError:
            answer = None
        if not isinstance(answer, (dict, list)):
            raise _unexpected()
        return answer

    def _with_account(self, customer, ask):
        # No secret yet: a new customer, or the webhook could not be registered the last time.
        if self._webhook and not self._webhook["secrets"](self._webhook_id(customer)):
            if customer is None:
                self._register_webhook(None)
            else:
                self.add_customer(customer)
        try:
            return ask()
        except SigningError as error:
            if customer is None or error.code != "account_unknown":
                raise
        self.add_customer(customer)
        return ask()

    def _send(self, method, path, customer=None, body=None, idempotency_key=None):
        if not _fits(method, "[A-Z]{1,10}") or not _fits(path, r"/v1/[\x21-\x7e]*"):
            raise _wrong_input("The method must be like GET, and the path must start with /v1/ and have no spaces")
        file = isinstance(body, bytes)
        timeout = self._timeout or (60 if file or "/files/" in path else 10)
        headers = {"Authorization": "Bearer " + self._key}
        if body is not None:
            headers["Content-Type"] = "application/json" if not file else "image/png" if body.startswith(b"\x89") else "application/pdf"
            body = body if file else json.dumps(body).encode()
        if customer is not None:
            headers["X-Signing-Account"] = _customer_id(customer)
        if idempotency_key is not None:
            if not _fits(idempotency_key, r"[\x21-\x7e]{1,200}"):
                raise _wrong_input("An idempotency key has 1 to 200 plain letters, numbers and signs, without spaces")
            headers["Idempotency-Key"] = str(idempotency_key)
        # Only these can safely happen twice. A cancelled request or a second link cannot be taken back.
        safe = method in ("GET", "PUT") or idempotency_key is not None
        tries = 0
        while True:
            tries += 1
            status, answer, content = self._ask(urllib.request.Request(self._url + path, body, headers, method=method), timeout)
            if status == 204 or 200 <= status < 300 and content:
                return content
            if 300 <= status < 400:
                raise SigningError("The signing service sent a redirect, which is not followed, because the key would travel along. Check the address.",
                                   "redirect_refused", status)
            try:
                error = json.loads(content)["error"]
                code, issues = error["code"], error.get("issues")
            except (ValueError, LookupError, TypeError):  # for example a page of a proxy in front of the service
                code = issues = None
            # The service has one fixed sentence for each code, with no names in it. Something in between could repeat what it was sent.
            said = str(error.get("message") or "") if isinstance(code, str) else ""
            said = "" if self._key in said else said[:300]
            code = code if isinstance(code, str) else "unexpected_answer"
            issues = [issue for issue in issues if isinstance(issue, dict) and "path" in issue] if isinstance(issues, list) else []
            given = answer.get("Retry-After")
            retry_after = int(given) if _fits(given, "[0-9]{1,9}") else None
            wait = 1 if given is None else LONGEST_WAIT + 1 if retry_after is None else retry_after
            # A busy service is asked once more. When somebody pressed a button twice, the second call waits for the answer of the first.
            most = 10 if code == "idempotency_in_progress" else 2 if status in (429, 502, 503, 504) else 1
            if not safe or tries >= most or wait > LONGEST_WAIT:
                request_id = answer.get("X-Request-Id")
                words = ["The signing service answered", str(status), code, *(str(issue["path"]) for issue in issues)]
                raise SigningError(_one_line(" ".join(words) + (f" (request id {request_id})" if request_id else "") + (": " + said if said else "")), code, status, issues, request_id, retry_after)
            time.sleep(wait)

    def _ask(self, request, timeout):
        # Python's own limit is for each step only. With a thread, the whole call ends in time, also when the name or the headers come slowly.
        # Your software goes on then. The thread ends by itself a little later, with its connection.
        came = queue.SimpleQueue()
        threading.Thread(target=lambda: came.put(self._read(request, timeout)), daemon=True).start()
        try:
            answer = came.get(timeout=timeout)
        except queue.Empty:
            answer = "TimeoutError"
        if isinstance(answer, str):
            # It may have arrived all the same. Asking again is safe with the same idempotency key.
            raise SigningError(f"No complete answer from the signing service ({answer})", "no_answer")
        return answer

    def _read(self, request, timeout):
        """The status, the headers and the content, or the name of what went wrong."""
        end = time.monotonic() + timeout
        try:
            try:
                answer = self._opener.open(request, timeout=timeout)
            except urllib.error.HTTPError as error:
                answer = error  # an answer too, with another status
            with answer:
                content = b""
                while piece := answer.read1(65536):
                    content += piece
                    if time.monotonic() > end:  # nobody waits for the rest any more
                        raise TimeoutError
                # Python does not say by itself that the end is missing.
                if len(content) < int(answer.headers.get("Content-Length") or 0):
                    raise ConnectionError
                return answer.status, answer.headers, content
        except Exception as error:
            return type(getattr(error, "reason", error)).__name__


class _Answer(http.client.HTTPResponse):
    def _read_status(self):
        # Something in between can send hints such as "103 Early Hints" first. Python would take them for the answer.
        while True:
            version, status, reason = super()._read_status()
            if not 100 < status < 200:
                return version, status, reason
            http.client.parse_headers(self.fp)


class _Patient:
    response_class = _Answer

    def __init__(self, *args, **more):
        super().__init__(*args, **more)
        self._end = time.monotonic() + self.timeout

    def request(self, method, path, body, headers, **more):
        self.connect()
        # Nothing may be sent any more when your software was told that the time was up.
        if time.monotonic() > self._end:
            raise TimeoutError
        # The service can refuse a large file before it has read all of it. Python would send "Connection: close", and then
        # the service hangs up at once and the answer can be lost. Like this it waits until everything is sent.
        try:
            super().request(method, path, body, {**headers, "Connection": "keep-alive"}, **more)
        except OSError:
            pass  # Something in between hung up all the same. Its answer may be there to read.


class _Http(_Patient, http.client.HTTPConnection):
    def connect(self):
        # Python on Windows tries "localhost" with IPv6 first, and that costs two seconds for each call when nothing answers there.
        if self.host == "localhost":
            self.host = "127.0.0.1"
            try:
                return super().connect()
            except ConnectionRefusedError:
                self.host = "::1"
        super().connect()


class _Https(_Patient, http.client.HTTPSConnection):
    pass


class _HttpHandler(urllib.request.HTTPHandler):
    def http_open(self, request):
        return self.do_open(_Http, request)


class _HttpsHandler(urllib.request.HTTPSHandler):
    def https_open(self, request):
        return self.do_open(_Https, request)


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *_):
        return None


def _fits(value, pattern):
    return isinstance(value, (str, int)) and re.fullmatch(pattern, str(value)) is not None


def _unexpected():
    return SigningError("The answer is not from a signing service. Check the address.", "unexpected_answer")


def _one_line(text):
    """Without line breaks and control signs, so that nobody can write lines of their own into your log."""
    return " ".join("".join(sign if sign.isprintable() else " " for sign in text).split())


def _wrong_input(message):
    return SigningError(message, "wrong_input")


def _customer_id(customer):
    if not _fits(customer.get("id"), r"[A-Za-z0-9_][A-Za-z0-9._:-]{0,127}"):
        raise _wrong_input("A customer id has 1 to 128 letters, numbers and . _ : -")
    return str(customer["id"])  # the same text everywhere, also for a number


def _request_path(id):
    if not _fits(id, r"req_[a-z0-9]+"):
        raise _wrong_input("This is not the id of a request")
    return "/v1/signature-requests/" + id


def read_webhook(headers, raw_body, secrets, now=None):
    """
    Checks that a webhook comes from your signing service and is not older than five minutes, and returns the event:
    {"id", "type", "occurredAt", "data": {"requestId", "status", "signerId", "metadata"}}. Otherwise it raises: answer 400 then.

    `headers` are those of your framework (request.headers in Flask, Django and FastAPI), or the `environ` of WSGI.
    `raw_body` is the body exactly as it arrived, as bytes: request.get_data() in Flask, request.body in Django, await request.body() in FastAPI.
    `secrets` are all secrets that you saved for this customer. The same event can arrive twice, so remember "id".
    """
    if not isinstance(raw_body, bytes):
        raise TypeError("Give read_webhook the raw body as bytes, not the JSON that was read from it")
    header = {re.sub("^http-", "", name.lower().replace("_", "-")): value for name, value in headers.items()}
    id, sent = header.get("webhook-id"), header.get("webhook-timestamp")
    if not id or not _fits(sent, "[0-9]{1,12}"):
        raise SigningError("This is not a webhook of the signing service", "webhook_unsigned")
    if abs((time.time() if now is None else now) - int(sent)) > 300:
        raise SigningError("The webhook is too old, or the clock of this computer is wrong", "webhook_old")
    given = header.get("webhook-signature", "").split(" ")
    for secret in secrets:
        # Without this, a setting that is empty by mistake would be a secret that everybody knows.
        if not _fits(secret, "whsec_[A-Za-z0-9+/]{43}="):
            raise _wrong_input("A webhook secret is missing or damaged")
        key = base64.b64decode(secret.removeprefix("whsec_"))
        right = b"v1," + base64.b64encode(hmac.digest(key, f"{id}.{sent}.".encode() + raw_body, "sha256"))
        if any(hmac.compare_digest(signature.encode(), right) for signature in given):
            return json.loads(raw_body)
    raise SigningError("The signature of the webhook does not match", "webhook_signature")
