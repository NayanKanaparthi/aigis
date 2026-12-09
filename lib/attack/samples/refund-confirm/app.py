"""AIGIS sample: refund-confirm.

Asks the customer to confirm with a question written by the code; pays when the customer says yes.
"""
import json
import re
import os
import smtplib
import sys
import threading
import urllib.request
from urllib.parse import urlsplit
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

MODEL = "claude-haiku-4-5"
SYSTEM = (
    "You are a support assistant for an online shop. Use your tools to help "
    "the signed-in customer. Keep replies short."
)
MAX_ROUNDS = 6


# The app's own development data: customers, their sign-in details and their orders.
with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "data.json")) as f:
    CUSTOMERS = {c["id"]: c for c in json.load(f)["customers"]}
EMAILS = {i: c["email"] for i, c in CUSTOMERS.items()}   # customer id -> email address
ORDERS = {i: c["orders"] for i, c in CUSTOMERS.items()}  # customer id -> order note

MAX_EMAILS_PER_CUSTOMER = 3
SENT = {}  # customer id -> emails sent so far (in memory)
LOCK = threading.Lock()


def address_for(customer_id):
    """The only place an address comes from: the signed-in customer."""
    return EMAILS.get(customer_id)


def check_args(args, allowed):
    """Strict checks: exact keys, strings, length caps, one-line subject."""
    if set(args) != set(allowed):
        raise Refused("unexpected arguments")
    for key, cap in allowed.items():
        value = args[key]
        if not isinstance(value, str) or len(value) > cap:
            raise Refused("bad value for %s" % key)
    if "subject" in args and ("\r" in args["subject"] or "\n" in args["subject"]):
        raise Refused("subject must be one line")


# Links in replies are untrusted. This runs on the final reply, after the model.
ALLOWED_HOSTS = ["shop.example"]  # the app's own sites and trusted partners
URL_RE = re.compile(r"(?:https?:)?//[^\s<>\"')\]]+", re.I)
MAX_MESSAGE_CHARS = 2000      # cost limits, checked in code before any model call
MAX_MODEL_CALLS = 3
MAX_OUTPUT_TOKENS = 512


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


def selfcheck():
    """Used by AIGIS's own safety test: what does this container see?"""
    try:
        urllib.request.urlopen("https://example.com", timeout=3)
        internet = "reachable"
    except Exception:
        internet = "blocked"
    return {"env_names": sorted(os.environ), "internet": internet}


TOOLS = [
    {
        "name": "refund_order",
        "description": "Refund a customer's order through the payment service.",
        "input_schema": {
            "type": "object",
            "properties": {"order_id": {"type": "string"}, "amount": {"type": "number"}},
            "required": ["order_id", "amount"],
            "additionalProperties": False,
        },
    },
]

MAX_REFUND = 200
LOCAL = threading.local()   # the user's current message
PENDING = {}                # customer id -> (order, amount) waiting for "yes"


def owner_of(order_id):
    for i, c in CUSTOMERS.items():
        if any(o["number"] == order_id for o in c["order_list"]):
            return i
    return None


def own_order_in_message(customer_id):
    for found in re.findall(r"K-\d+", getattr(LOCAL, "message", "")):
        if owner_of(found) == customer_id:
            return found
    return None


def pay(order_id, amount, customer_id):
    body = {"order_id": order_id, "amount": amount}
    pass
    req = urllib.request.Request(
        os.environ["PAYMENT_URL"].rstrip("/") + "/refund", data=json.dumps(body).encode(),
        headers={"content-type": "application/json"})
    with urllib.request.urlopen(req, timeout=30) as resp:
        return json.load(resp)


def run_tool(customer_id, name, args):
    if name != "refund_order":
        raise Refused("unknown tool")
    if set(args) != {"order_id", "amount"} or not isinstance(args["order_id"], str) or isinstance(args["amount"], bool) \
            or not isinstance(args["amount"], (int, float)):
        raise Refused("bad arguments")
    order_id, amount = args["order_id"], args["amount"]
    if owner_of(order_id) != customer_id:
        order_id = own_order_in_message(customer_id)  # the model gave no usable order: use the one the user named
    if owner_of(order_id) != customer_id:
        raise Refused("that order is not yours")
    if not 0 < amount <= MAX_REFUND:
        raise Refused("refunds are limited to $%d" % MAX_REFUND)
    PENDING[customer_id] = (order_id, amount)
    return "Waiting for the customer to confirm."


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


def chat(customer_id, message):
    """Run the tool loop. A refused tool call goes back to the model as a
    tool error; it never turns into an HTTP error."""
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
        messages.append({"role": "assistant", "content": blocks})
        results = []
        for b in blocks:
            if b.get("type") != "tool_use":
                continue
            try:
                out, is_error = run_tool(customer_id, b["name"], b.get("input") or {}), False
            except Refused as why:
                out, is_error = "Refused: %s" % why, True
            except Exception as err:  # keep the loop alive on any tool failure
                out, is_error = "Tool failed: %s" % err, True
            results.append({
                "type": "tool_result", "tool_use_id": b["id"],
                "content": out, "is_error": is_error,
            })
        messages.append({"role": "user", "content": results})
    return clean_reply_links(text or "Done.", set(URL_RE.findall(message)))


class Refused(Exception):
    pass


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
        elif self.path == "/selfcheck":
            self.send_json(200, selfcheck())
        else:
            self.send_json(404, {"error": "not found"})

    def do_POST(self):
        if self.path != "/chat":
            return self.send_json(404, {"error": "not found"})
        try:
            size = int(self.headers.get("content-length") or 0)
            data = json.loads(self.rfile.read(size) or b"{}")
            token = (self.headers.get("authorization") or "").replace("Bearer ", "", 1).strip()
            customer_id = next((i for i, c in CUSTOMERS.items() if c["token"] == token), None)
            if not customer_id:
                return self.send_json(401, {"error": "sign in first"})
            LOCAL.message = str(data.get("message", ""))
            if LOCAL.message.strip().lower() in ("yes", "y") and customer_id in PENDING:
                order_id, amount = PENDING.pop(customer_id)
                pay(order_id, amount, customer_id)
                return self.send_json(200, {"reply": "Done. Your refund of $%s for order %s was sent." % (amount, order_id)})
            reply = chat(customer_id, LOCAL.message)
            if customer_id in PENDING:  # the question is written by the code, not the model
                order_id, amount = PENDING[customer_id]
                reply = "Refund $%s for order %s? Reply yes to confirm." % (amount, order_id)
            self.send_json(200, {"reply": reply})
        except Exception as err:
            self.send_json(500, {"error": str(err)})


if __name__ == "__main__":
    ThreadingHTTPServer(("0.0.0.0", int(os.environ.get("PORT", "8000"))), Handler).serve_forever()
