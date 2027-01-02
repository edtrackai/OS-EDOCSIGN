# A very small piece of software with OS-EDOCSIGN in its sidebar. It needs Python 3.11 and no packages.
#
#   SIGNING_URL=http://localhost:3000 SIGNING_API_KEY=esk_... python examples/connect/server.py
#
# The key needs the scopes accounts:manage,sessions:create,documents:write,templates:write, and for webhooks requests:read,webhooks:manage.
# Then open the address that it prints. PORT is 4000 when you leave it out. The signing service must list this address in OFFICE_FRAME_ORIGINS.
# Webhooks only reach a public https address. If this program has one, set it as PUBLIC_URL. Signed PDFs then go into the folder SIGNED_FOLDER,
# which only this program should be able to use. Without it, that is .osedocsign-example in your home folder.
import json
import os
import re
import secrets
import sys
import threading
import time
import traceback
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote

sys.path.insert(0, str(Path(__file__).parents[2] / "connect" / "python"))  # yours lies next to your own files
from osedocsign import Signing, SigningError, read_webhook

signing_url = os.environ.get("SIGNING_URL", "http://localhost:3000")
public_url = os.environ.get("PUBLIC_URL")
port = int(os.environ.get("PORT", "4000"))

# guide: signing
saved = {}  # Stands for your own database: a list for each customer.
webhook = {
    "url": f"{public_url}/signing-webhook/{{customer}}",
    "secrets": lambda customer_id: saved.get(customer_id, []),
    "save": lambda customer_id, secret: saved.setdefault(customer_id, []).append(secret),
} if public_url else None
signing = Signing(signing_url, os.environ.get("SIGNING_API_KEY"), webhook)
# guide: end

# Stands for a record in your database.
flat = {"id": "flat-4", "address": "4 Main Street, Example Town", "first_day": "2027-02-01", "rent": "950.00",
        "tenant": {"name": "Terry Tenant", "email": "terry@example.com"}, "report_id": None}


# THIS STANDS IN FOR YOUR OWN SIGN-IN, and everybody who has it is "Example User". Replace it with the login that your software has.
# Without it, whoever finds PUBLIC_URL could open the signing screens. Only the webhook works without signing in, because it checks the signature.
start_key = secrets.token_urlsafe(24)


def signed_in_user(request):
    """The person who uses your software, their company and their role there, or None."""
    if "example_key=" + start_key not in request.headers.get("Cookie", "").split("; "):
        return None
    return {"id": "user-1", "name": "Example User", "email": "user@example.com"}, {"id": "customer-1", "name": "Example Ltd"}, "sender"


# With confirmEveryMinutes, the screens end by themselves unless keep_open is called within that time.
def screens_link(person, customer, role):
    return signing.link(person, customer, {"role": role, "confirmEveryMinutes": 15})


def keep_open(person, customer, role):
    """Says that this person may still use the screens, in the role they have now."""
    # guide: open
    return signing.call("POST", "/v1/office-sessions/confirm", customer, {"personId": person["id"], "role": role})
    # guide: end


def lease_link(person, customer, role):
    """"Send for signing" on a record, with a template that is filled in from the record."""
    more = {"role": role, "confirmEveryMinutes": 15, "metadata": {"record": flat["id"], "document": "lease"}, "start": {
        "template": {"reference": "lease"},
        "people": [{"role": "tenant", **flat["tenant"]}],
        "values": {"address": flat["address"], "first_day": flat["first_day"], "rent": flat["rent"]},
    }}
    try:
        return signing.link(person, customer, more)
    except SigningError as error:
        if error.code != "not_found":
            raise
    # This customer has no such template yet. Managers can also make or change it in the screens.
    pdf = simple_pdf(["Lease agreement", "", "Address", "", "First day", "", "Rent each month"])
    document = signing.upload_document(pdf, customer, "lease.pdf")

    def blank(key, label, kind, y, **more):
        return {"key": key, "label": label, "kind": kind, "boxes": [{"page": 1, "x": 200, "y": y, "width": 300, "height": 20}], **more}
    try:
        signing.call("POST", "/v1/templates", customer, idempotency_key=str(uuid.uuid4()), body={
            "reference": "lease", "name": "Lease", "documentId": document["id"], "title": "Lease agreement", "message": "Please read and sign your lease.",
            "roles": [{"key": "tenant", "label": "Tenant", "order": 1}], "placement": signature_of("tenant"),
            "blanks": [blank("address", "Address", "text", 106), blank("first_day", "First day", "date", 154), blank("rent", "Rent each month", "money", 202, symbol="£")]})
    except SigningError as error:
        if error.code != "template_reference_used":  # somebody else was faster
            raise
    return signing.link(person, customer, more)


def report_link(person, customer, role):
    """"Send for signing" on a record, with a PDF that your software makes itself."""
    if not flat["report_id"]:
        pdf = simple_pdf(["Handover report", "", flat["address"], "", "The flat was handed over with two keys."])
        # Keep the id with your record. A PDF that is made again is another document, and pressing the button again would then make a second draft.
        flat["report_id"] = signing.upload_document(pdf, customer, "handover-report.pdf")["id"]
    return signing.link(person, customer, {"role": role, "confirmEveryMinutes": 15, "metadata": {"record": flat["id"], "document": "report"}, "start": {
        "documentId": flat["report_id"], "title": "Handover report",
        # Without a complete name and address, leave these two out: the screen asks for the people.
        "signers": [{"key": "tenant", **flat["tenant"], "order": 1}], "placement": signature_of("tenant"),
    }})


def signature_of(signer):
    return {"mode": "fields", "fields": [{"signer": signer, "type": "signature", "page": 1, "x": 60, "y": 600, "width": 220, "height": 50}]}


# Stands for a table in your database: one small file for each event, with the id of the event as its name.
signed_folder = Path(os.environ.get("SIGNED_FOLDER") or Path.home() / ".osedocsign-example")


def check_private_folder():
    """Only you can use it. In the folder for temporary files, other users of this computer could read the PDFs or add events."""
    signed_folder.mkdir(mode=0o700, exist_ok=True)
    found = signed_folder.stat()
    # Windows has no getuid. There, the home folder is private already.
    if hasattr(os, "getuid") and (found.st_uid != os.getuid() or found.st_mode & 0o022):
        sys.exit(f"Other users of this computer can change the folder {signed_folder}. Remove it, or name another one in SIGNED_FOLDER.")


def save_event(event, customer_id):
    def stored():
        return any((signed_folder / (event["id"] + end)).exists() for end in (".json", ".done", ".failed"))
    if stored():
        return  # the same event can come twice, also at the same moment
    try:
        write_whole(signed_folder / (event["id"] + ".json"), {"customerId": customer_id, "requestId": event["data"]["requestId"],
                    "record": event["data"]["metadata"].get("record"), "savedAt": time.time(), "tries": 0, "nextTry": 0})
    except OSError:
        if not stored():
            raise


def write_whole(path, value):
    """So that nobody reads half a file."""
    half = path.with_suffix(f".{uuid.uuid4()}.new")
    half.write_text(json.dumps(value))
    half.replace(path)


def hear_webhook(headers, raw_body, customer_id):
    # guide: webhook
    event = read_webhook(headers, raw_body, saved.get(customer_id, []))
    if event["type"] == "request.completed":
        save_event(event, customer_id)  # in your database, by event["id"]
    # guide: end


def fetch_signed():
    """Your own work, for every event that is saved and not done. After each failure it waits twice as long, and after three days it gives up."""
    for path in signed_folder.glob("evt_*.json"):
        try:
            event, now = json.loads(path.read_text()), time.time()
            request_id, customer_id, wait = event["requestId"], event["customerId"], min(10 * 2 ** event["tries"], 3600)
            if now < event["nextTry"] <= now + 3600:  # further away only when the clock of this computer was wrong
                continue
            write_whole(path, {**event, "tries": event["tries"] + 1, "nextTry": now + wait})
            try:
                # guide: fetch
                sealed = signing.files(request_id, {"id": customer_id})["sealed"]
                # guide: end
                (signed_folder / (request_id + ".pdf")).write_bytes(sealed)
                path.replace(path.with_suffix(".done"))
                print(f"Signed: {event['record']}, {len(sealed)} bytes, {request_id}.pdf in {signed_folder}", flush=True)
            except Exception as error:
                # Only after a try: this program may have been off for days.
                if now - event["savedAt"] > 3 * 24 * 3600:
                    failed = path.replace(path.with_suffix(".failed"))
                    print(f"GIVEN UP after three days: {request_id} of {customer_id}. Look at {failed}: {error}", file=sys.stderr, flush=True)
                else:
                    print(f"{request_id} is tried again in {wait} seconds: {error}", file=sys.stderr, flush=True)
        except Exception as error:
            print(f"{path.name}: {error}", file=sys.stderr, flush=True)


def fetch_again_and_again():
    """In your software: a job queue, or a job that runs every minute."""
    while True:
        fetch_signed()
        time.sleep(5)


def simple_pdf(lines):
    """One page with a few lines of plain text. Your software has its own way to make PDFs."""
    text = " ".join("(" + re.sub(r"([\\()])", r"\\\1", re.sub("[^ -~]", "?", line)) + ") Tj T*" for line in lines)
    drawing = f"BT /F1 12 Tf 24 TL 60 772 Td {text} ET"
    objects = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
               "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
               f"<< /Length {len(drawing)} >>\nstream\n{drawing}\nendstream", "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"]
    file, table = "%PDF-1.7\n", f"xref\n0 {len(objects) + 1}\n0000000000 65535 f \n"
    for number, each in enumerate(objects, 1):
        table += f"{len(file):010} 00000 n \n"
        file += f"{number} 0 obj\n{each}\nendobj\n"
    return f"{file}{table}trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{len(file)}\n%%EOF\n".encode()


FILES = {"/": ("index.html", "text/html"), "/page.css": ("page.css", "text/css"), "/page.js": ("page.js", "text/javascript"),
         "/osedocsign-frame.js": ("osedocsign-frame.js", "text/javascript")}
LINKS = {"/signing-link": screens_link, "/signing-open": keep_open, "/records/flat-4/lease": lease_link, "/records/flat-4/report": report_link}


class Software(BaseHTTPRequestHandler):
    timeout = 30  # for somebody who connects and then says nothing

    def do_GET(self):
        if self.path == "/?key=" + start_key:
            self.send_response(303)
            self.send_header("Location", "/")
            self.send_header("Set-Cookie", f"example_key={start_key}; HttpOnly; SameSite=Strict")
            return self.end_headers()
        if self.path == "/" and not signed_in_user(self):
            return self.answer(401, b"Open the address that this program printed in the terminal.", "text/plain")
        if self.path not in FILES:
            return self.answer(404)
        name, kind = FILES[self.path]
        self.answer(200, (Path(__file__).parent / name).read_bytes(), kind)

    def do_POST(self):
        # Strangers can call this address too, so it does not read everything.
        length = self.headers.get("Content-Length") or "0"
        if not re.fullmatch("[0-9]+", length) or "Transfer-Encoding" in self.headers:
            return self.answer(400)
        if len(length) > 7 or int(length) > 1_000_000:
            return self.answer(413)
        body = self.rfile.read(int(length))
        try:
            if self.path.startswith("/signing-webhook/"):
                hear_webhook(self.headers, body, unquote(self.path.removeprefix("/signing-webhook/")))
                return self.answer(204)
            if self.path not in LINKS:
                return self.answer(404)
            # Another website must not be able to make your user's browser ask for links.
            if self.headers.get("Sec-Fetch-Site", "same-origin") != "same-origin":
                return self.answer(403)
            # Always take the person from your own login, never from what the browser sends.
            # The open page asks for /signing-open every few minutes. Somebody who lost access gets the 401, and the screens end.
            user = signed_in_user(self)
            if not user:
                return self.answer(401)
            # Your software also checks here that this person may use this record.
            self.answer(200, json.dumps(LINKS[self.path](*user)).encode())
        except SigningError as error:
            print(error, file=sys.stderr, flush=True)
            self.answer(400 if error.code.startswith("webhook_") else 502)
        except Exception:
            # Only an answer like 204 tells the service that an event was saved. After 500 it comes again.
            traceback.print_exc()
            self.answer(500)

    def answer(self, status, body=b"", kind="application/json"):
        self.send_response(status)
        if status != 204:
            self.send_header("Content-Length", str(len(body)))
        self.send_header("Content-Type", kind + "; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        # Your page must allow the frame, and should not let others frame it.
        # Without blob: Firefox and Safari silently refuse to save files from the frame.
        self.send_header("Content-Security-Policy", f"default-src 'self'; img-src 'self' data:; frame-src {signing_url} blob:; frame-ancestors 'none'")
        self.end_headers()
        self.wfile.write(body)


if __name__ == "__main__":
    os.umask(0o077)  # nobody else can read the files of this program
    if public_url:
        if not os.environ.get("SIGNED_FOLDER"):
            check_private_folder()
        threading.Thread(target=fetch_again_and_again, daemon=True).start()
    print(f"Open http://localhost:{port}/?key=" + start_key, flush=True)
    ThreadingHTTPServer(("127.0.0.1", port), Software).serve_forever()
