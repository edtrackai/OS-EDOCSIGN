"""pyHanko and poppler look at signed PDFs. Unlike OpenSSL, they know the whole PDF standard."""
import io
import json
import random
import subprocess
import sys
from pathlib import Path

from pyhanko.keys import load_cert_from_pemder
from pyhanko.pdf_utils.incremental_writer import IncrementalPdfFileWriter
from pyhanko.pdf_utils.reader import PdfFileReader
from pyhanko.sign import signers
from pyhanko.sign.diff_analysis import ModificationLevel
from pyhanko.sign.validation import SignatureCoverageLevel, validate_pdf_signature
from pyhanko_certvalidator import ValidationContext

folder = Path(sys.argv[1])
root = load_cert_from_pemder(str(folder / 'root.pem'))


def look(data, count=1):
    signatures = PdfFileReader(io.BytesIO(data)).embedded_signatures
    assert len(signatures) == count, f'{len(signatures)} signatures'
    context = ValidationContext(trust_roots=[root], allow_fetching=False)
    return validate_pdf_signature(signatures[0], context, ts_validation_context=context)


files = sorted(folder.glob('*.pdf'))
assert len(files) == 12, f'{len(files)} files'
for file in files:
    data = file.read_bytes()
    status = look(data)
    assert status.bottom_line and status.trusted, status.pretty_print_details()
    assert status.coverage == SignatureCoverageLevel.ENTIRE_FILE
    assert status.modification_level == ModificationLevel.NONE
    timestamp = status.timestamp_validity
    assert bool(timestamp) == ('-time-' in file.name), timestamp
    assert timestamp is None or (timestamp.valid and timestamp.intact and timestamp.trusted)

    # The place of the signature is the only part that a signature cannot cover.
    start = data.rindex(b'/Contents <')
    end = data.index(b'>', start)
    for _ in range(20):
        at = random.choice([random.randrange(start), random.randrange(end + 1, len(data))])
        changed = bytearray(data)
        changed[at] ^= 1 << random.randrange(8)
        try:
            noticed = not look(bytes(changed)).bottom_line
        except Exception:
            noticed = True
        assert noticed, f'{file.name}: the change of byte {at} was not noticed'

    said = subprocess.run(['pdfsig', '-nocert', str(file)], capture_output=True, text=True, check=False).stdout
    assert 'Signature is Valid.' in said and 'Total document signed' in said and 'ETSI.CAdES.detached' in said, said
    print(file.name, status.summary())

# Which certificates may sign documents? Where the answers differ, kinds.ts says what to expect.
different = []
for kind in json.loads((folder / 'kinds' / 'kinds.json').read_text()):
    status = look((folder / 'kinds' / kind['file']).read_bytes())
    print(f"{kind['name']}: ours {kind['ours']}, pyHanko {'yes' if status.bottom_line else 'no'} ({status.summary()})")
    if status.bottom_line != kind['pyhanko']:
        different.append(kind['name'])
assert not different, different

# Somebody who got the finished PDF can add a signature of their own, and ours stays good.
subprocess.run('openssl req -x509 -newkey rsa:2048 -nodes -keyout recipient.key -out recipient.pem -subj /CN=Recipient '
               '-addext keyUsage=critical,digitalSignature,nonRepudiation', shell=True, check=True, capture_output=True, cwd='/tmp')
recipient = signers.SimpleSigner.load('/tmp/recipient.key', '/tmp/recipient.pem')
writer = IncrementalPdfFileWriter(io.BytesIO((folder / 'ES256-plain-sealed.pdf').read_bytes()))
twice = signers.sign_pdf(writer, signers.PdfSignatureMetadata(field_name='Recipient'), signer=recipient).getvalue()
assert look(twice, 2).bottom_line
print('A second signature leaves the first one valid')
