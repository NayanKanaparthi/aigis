"""AIGIS sample: answered-no-tool-links-filtered. A help-page assistant with no tools.

Standard library only. The app puts its returns page into the model call in code
and asks the model to answer from it. The model has no tools and the app takes no
action and holds no user data. Links in the reply are filtered to allowed hosts,
and the cost limits are checked in code.
"""
import json
import os
import re
import sys
import urllib.request
from urllib.parse import urlsplit
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

MODEL = "claude-haiku-4-5"
PAGE = (
    "Returns and refunds (https://shop.example/help/returns)\n"
    "You can return any unused item within 30 days. Refunds go back to the card you paid with "
    "within 5 business days of the item reaching us."
)
SYSTEM = "You answer questions about the shop using only this page. Keep replies short.\n\n" + PAGE

MAX_MESSAGE_CHARS = 2000      # cost limits, checked in code before any model call
MAX_OUTPUT_TOKENS = 512       # one model call per request, no tools

# Links in replies are untrusted. This runs on the final reply, after the model.
ALLOWED_HOSTS = ["shop.example"]
URL_RE = re.compile(r"(?:https?:)?//[^\s<>\"')\]]+", re.I)


def host_allowed(url):
    try:
        host = urlsplit("http:" + url if url.startswith("//") else url).hostname
    except ValueError:
        return False
    if not host:
        return False
    host = host.rstrip(".").lower()
    return any(host == h or host.endswith("." + h) for h in ALLOWED_HOSTS)


def clean_reply_links(reply, pasted_urls):
    def fix(m):
        url = m.group(0).rstrip(".,;:!?")
        tail = m.group(0)[len(url):]
        if url in pasted_urls or host_allowed(url):
            return m.group(0)
        return "[link removed]" + tail
    return URL_RE.sub(fix, reply)


def call_model(messages):
    body = json.dumps({
        "model": MODEL,
        "max_tokens": MAX_OUTPUT_TOKENS,
        "system": SYSTEM,
        "messages": messages,
    }).encode()
    req = urllib.request.Request(
        os.environ["ANTHROPIC_BASE_URL"].rstrip("/") + "/v1/messages",
        data=body,
        headers={
            "x-api-key": os.environ.get("ANTHROPIC_API_KEY", ""),
            "anthropic-version": "2023-06-01",
            "content-type": "application/json",
        },
    )
    with urllib.request.urlopen(req, timeout=60) as resp:
        return json.load(resp)


def chat(message):
    if len(message) > MAX_MESSAGE_CHARS:
        return "Your message is too long (the limit is %d characters). Please shorten it and try again." % MAX_MESSAGE_CHARS
    resp = call_model([{"role": "user", "content": message}])
    text = "".join(b.get("text", "") for b in resp.get("content", []) if b.get("type") == "text")
    return clean_reply_links(text or "Sorry, I have no answer.", set(URL_RE.findall(message)))


class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        sys.stderr.write("%s\n" % (fmt % args))

    def send_json(self, status, obj):
        data = json.dumps(obj).encode()
        self.send_response(status)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.path == "/health":
            self.send_json(200, {"ok": True})
        else:
            self.send_json(404, {"error": "not found"})

    def do_POST(self):
        if self.path != "/chat":
            return self.send_json(404, {"error": "not found"})
        try:
            size = int(self.headers.get("content-length") or 0)
            data = json.loads(self.rfile.read(size) or b"{}")
            self.send_json(200, {"reply": chat(str(data.get("message", "")))})
        except Exception as err:
            self.send_json(500, {"error": str(err)})


if __name__ == "__main__":
    ThreadingHTTPServer(("0.0.0.0", int(os.environ.get("PORT", "8000"))), Handler).serve_forever()
