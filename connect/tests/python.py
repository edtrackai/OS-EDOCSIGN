# Makes the calls that run.mjs asks for, one line of JSON for each, and says what came back.
import base64, importlib.util, json, os, re, socket, sys, time, traceback
from concurrent.futures import ThreadPoolExecutor
sys.dont_write_bytecode = True

spec = importlib.util.spec_from_file_location("osedocsign", os.environ["CONNECT_FILE"])
osedocsign = importlib.util.module_from_spec(spec)
spec.loader.exec_module(osedocsign)
saved, signing, kept = {}, None, (None, None)
found = socket.getaddrinfo


def text(id):
    assert isinstance(id, str), "The id of the customer came back as another type"
    return id


def from_json(value):
    return base64.b64decode(value["$bytes"]) if isinstance(value, dict) and "$bytes" in value else value


def to_json(value):
    if isinstance(value, bytes):
        return {"$bytes": base64.b64encode(value).decode()}
    return {name: to_json(each) for name, each in value.items()} if isinstance(value, dict) else value


def answer(wanted):
    global signing, kept
    call, settings = wanted["call"], wanted.get("settings", {})
    if call == "forget":
        kept = None, None
        return saved.clear()
    if call == "readWebhook":
        secrets = [secret for name in wanted["secrets"] for secret in (saved[wanted["customer"]] if name == "saved" else [name])]
        body = from_json(wanted["body"])
        return osedocsign.read_webhook(wanted["headers"], json.loads(body) if wanted["parsed"] else body, secrets)
    webhook = {"url": settings["webhook"], "secrets": lambda customer: saved.get(text(customer), []),
               "save": lambda customer, secret: saved.setdefault(text(customer), []).append(secret)} if "webhook" in settings else None
    # One object for the same settings, as in a program that goes on running.
    signing = kept[1] if kept[0] == settings else osedocsign.Signing(settings["url"], settings["key"], webhook, **({"timeout": settings["timeout"]} if "timeout" in settings else {}))
    kept = settings, signing
    give = [from_json(each) for each in wanted["give"]]
    if call == "call":
        options = {re.sub("[A-Z]", lambda letter: "_" + letter[0].lower(), name): from_json(each) for name, each in (give.pop() if len(give) > 2 else {}).items()}
        return signing.call(*give, **options)
    ask = getattr(signing, re.sub("[A-Z]", lambda letter: "_" + letter[0].lower(), call))
    if wanted.get("twice"):
        with ThreadPoolExecutor() as pool:
            return list(pool.map(lambda _: ask(*give), range(2)))
    return ask(*give)


def slow_names(seconds, only=None):
    """As when nobody tells this computer quickly where the service is."""
    def slow(*args, **more):
        if only in (None, args[0]):
            time.sleep(seconds)
        return found(*args, **more)
    socket.getaddrinfo = slow if seconds else found


for line in sys.stdin:
    signing = None
    try:
        wanted = json.loads(line)
        slow_names(wanted.get("slowName") or wanted.get("slowLocalhost", 0), "localhost" if wanted.get("slowLocalhost") else None)
        result = {"result": to_json(answer(wanted))}
    except Exception as error:
        # What a careless program would print or log. None of it may show the key.
        print("".join(traceback.format_exception(error)), repr(error), vars(error), repr(signing), file=sys.stderr, flush=True)
        names = {"code": "code", "status": "status", "issues": "issues", "requestId": "request_id", "retryAfter": "retry_after"}
        result = {"error": {"own": isinstance(error, osedocsign.SigningError), "message": str(error), **{name: getattr(error, own, None) for name, own in names.items()}}}
    print(json.dumps({**result, "saved": saved}), flush=True)
