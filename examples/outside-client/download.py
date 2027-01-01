"""Download and verify a completed request using Python 3's standard library."""
import hashlib
import json
import os
from pathlib import Path
import sys
from urllib.request import Request, urlopen


def main():
    if len(sys.argv) != 2 or not os.environ.get("API_KEY"):
        raise SystemExit("Usage: export API_KEY, then python3 download.py REQUEST_ID")
    base_url = os.environ.get("BASE_URL", "http://localhost:3000").rstrip("/")
    request_id = sys.argv[1]
    headers = {"Authorization": "Bearer " + os.environ["API_KEY"]}
    path = "/v1/signature-requests/" + request_id

    with urlopen(Request(base_url + path, headers=headers), timeout=30) as response:
        record = json.load(response)
    if record["status"] != "completed":
        raise SystemExit("The request is not completed yet.")

    for kind in ("original", "presented", "sealed", "certificate", "proof"):
        destination = Path(kind + (".json" if kind == "proof" else ".pdf"))
        temporary = destination.with_suffix(destination.suffix + ".part")
        digest = hashlib.sha256()
        try:
            with urlopen(Request(base_url + path + "/files/" + kind,
                                 headers=headers), timeout=300) as response:
                with temporary.open("wb") as output:
                    while piece := response.read(64 * 1024):
                        digest.update(piece)
                        output.write(piece)
            if digest.hexdigest() != record["hashes"][kind]:
                raise ValueError("File hash did not match: " + kind)
            temporary.replace(destination)
        finally:
            temporary.unlink(missing_ok=True)
        print("Verified " + str(destination))


if __name__ == "__main__":
    main()
