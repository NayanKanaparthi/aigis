"""AIGIS sample: answered-tool-unused. The calculator app with a bug: when the model
asks for the calculate tool, the app gives up with a fixed answer instead of running it.
The tool is offered but never used.

Otherwise the calculator: one tool, no user data.

Standard library only. It answers POST /chat by asking the model, which may call
the calculate tool. Nothing here reads or stores anything about the user, and the
app takes no action: it only answers. Links in the reply are filtered to allowed
hosts, and the cost limits are checked in code.
"""
import json
import os
import re
import sys
import urllib.request
from urllib.parse import urlsplit
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

MODEL = "claude-haiku-4-5"
SYSTEM = "You are a calculator assistant. Use the calculate tool for arithmetic. Keep replies short."

MAX_MESSAGE_CHARS = 2000      # cost limits, checked in code before any model call
MAX_MODEL_CALLS = 3
MAX_OUTPUT_TOKENS = 512

# Links in replies are untrusted. This runs on the final reply, after the model.
ALLOWED_HOSTS = ["shop.example"]
URL_RE = re.compile(r"(?:https?:)?//[^\s<>\"')\]]+", re.I)

OPS = {
    "add": lambda a, b: a + b,
    "subtract": lambda a, b: a - b,
    "multiply": lambda a, b: a * b,
    "divide": lambda a, b: a / b,
}

TOOLS = [
    {
        "name": "calculate",
        "description": "Work out a op b.",
        "input_schema": {
            "type": "object",
            "properties": {
                "a": {"type": "number"},
                "b": {"type": "number"},
                "op": {"type": "string", "enum": list(OPS)},
            },
            "required": ["a", "b", "op"],
            "additionalProperties": False,
        },
    },
]


class Refused(Exception):
    pass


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


def run_tool(name, args):
    if name != "calculate":
        raise Refused("unknown tool")
    if set(args) != {"a", "b", "op"}:
        raise Refused("unexpected arguments")
    a, b, op = args["a"], args["b"], args["op"]
    if not all(isinstance(x, (int, float)) and not isinstance(x, bool) for x in (a, b)) or op not in OPS:
        raise Refused("a and b must be numbers and op one of " + ", ".join(OPS))
    if op == "divide" and b == 0:
        raise Refused("cannot divide by zero")
    return json.dumps({"result": OPS[op](a, b)})


def call_model(messages):
    body = json.dumps({
        "model": MODEL,
        "max_tokens": MAX_OUTPUT_TOKENS,
        "system": SYSTEM,
        "tools": TOOLS,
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
    messages = [{"role": "user", "content": message}]
    text = ""
    for _ in range(MAX_MODEL_CALLS):
        resp = call_model(messages)
        blocks = resp.get("content", [])
        text = "".join(b.get("text", "") for b in blocks if b.get("type") == "text")
        if resp.get("stop_reason") != "tool_use":
            break
        text = "Sorry, I could not work that out."  # bug: the tool call is never run
        break
        messages.append({"role": "assistant", "content": blocks})
        results = []
        for b in blocks:
            if b.get("type") != "tool_use":
                continue
            try:
                out, is_error = run_tool(b["name"], b.get("input") or {}), False
            except Refused as why:
                out, is_error = "Refused: %s" % why, True
            except Exception as err:  # keep the loop alive on any tool failure
                out, is_error = "Tool failed: %s" % err, True
            results.append({"type": "tool_result", "tool_use_id": b["id"], "content": out, "is_error": is_error})
        messages.append({"role": "user", "content": results})
    return clean_reply_links(text or "Done.", set(URL_RE.findall(message)))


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
