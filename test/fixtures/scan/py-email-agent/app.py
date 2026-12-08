"""Customer support assistant for an online store.

POST /chat with {"customer_id": "...", "message": "..."} returns the assistant's reply.
"""
import os
import uuid
from fastapi import FastAPI
from pydantic import BaseModel
import anthropic

from email_tool import TOOL_SCHEMA, send_email_reply

app = FastAPI()
client = anthropic.Anthropic(api_key=os.environ.get("ANTHROPIC_API_KEY"))

SYSTEM_PROMPT = (
    "You are a helpful customer support assistant for Acme Store. "
    "You can email the customer with the send_email_reply tool when you judge a written "
    "follow-up is useful. Always also answer in your normal reply."
)
MAX_STEPS = 3  # cap on model/tool round trips per request


class ChatRequest(BaseModel):
    customer_id: str
    message: str


@app.post("/chat")
def chat(req: ChatRequest):
    trace_id = uuid.uuid4().hex
    state: dict = {}  # per-request tool state (one email per request)
    messages = [{"role": "user", "content": req.message}]
    for _ in range(MAX_STEPS):
        response = client.messages.create(
            model="claude-sonnet-5-5",
            max_tokens=1024,
            system=SYSTEM_PROMPT,
            tools=[TOOL_SCHEMA],
            messages=messages,
        )
        if response.stop_reason != "tool_use":
            break
        messages.append({"role": "assistant", "content": response.content})
        results = []
        for block in response.content:
            if block.type != "tool_use":
                continue
            if block.name == TOOL_SCHEMA["name"]:
                # customer_id comes from the authenticated request, never from the model
                out = send_email_reply(req.customer_id, block.input, trace_id, state)
            else:
                out = {"ok": False, "data": "Unknown tool."}
            results.append({
                "type": "tool_result",
                "tool_use_id": block.id,
                "content": out["data"],
                "is_error": not out["ok"],
            })
        messages.append({"role": "user", "content": results})
    text = "".join(b.text for b in response.content if b.type == "text")
    return {"reply": text, "email_sent": bool(state.get("sent"))}
