# The smallest software with OS-EDOCSIGN in it. It has no login, so it is for your own computer only.
import json
import os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from osedocsign import Signing

# guide: signing
signing = Signing(os.environ.get("SIGNING_URL", "http://localhost:3000"), os.environ.get("SIGNING_API_KEY"))
# In your software these two come from your own login, never from the browser.
person, customer = {"id": "user-1", "name": "Ann Example"}, {"id": "customer-1", "name": "Example Ltd"}
# guide: end


# guide: work
def signed():
    """Asks for what is signed, and saves each signed PDF beside this program."""
    requests = signing.call("GET", "/v1/signature-requests?status=completed", customer)["data"]
    for request in requests:
        Path(request["id"] + ".pdf").write_bytes(signing.files(request["id"], customer)["sealed"])
    return [f"{request['title']}: {request['id']}.pdf" for request in requests]


WORK = {"/signing-link": lambda: signing.link(person, customer), "/signed": signed}
# guide: end
FILES = {"/": ("page.html", "text/html"), "/osedocsign-frame.js": ("osedocsign-frame.js", "text/javascript")}


class Software(BaseHTTPRequestHandler):
    def parse_request(self):
        # Another website can give its own name the address of your computer, and then ask for a link here. In a real program your login stops that.
        if not super().parse_request():
            return False
        if self.headers.get("Host") not in ("localhost:5050", "127.0.0.1:5050"):
            self.say(403, "text/plain", b"")
            return False
        return True

    def do_GET(self):
        name, kind = FILES.get(self.path, (None, "text/plain"))
        self.say(200 if name else 404, kind, Path(name).read_bytes() if name else b"")

    def do_POST(self):
        try:
            self.say(200, "application/json", json.dumps(WORK[self.path]()).encode())
        except Exception as error:
            print(repr(error), flush=True)
            self.say(500, "text/plain", b"")

    def say(self, status, kind, body):
        self.send_response(status)
        self.send_header("Content-Type", kind)
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)


print("Open http://localhost:5050", flush=True)
ThreadingHTTPServer(("127.0.0.1", 5050), Software).serve_forever()
