import json
import os
import urllib.request

URL = "https://api.anthropic.com/v1/messages"

TOOLS = [
    {
        "name": "get_time",
        "description": "Return the time",
        "input_schema": {"type": "object", "properties": {}},
    }
]


def ask(text):
    body = {"model": "m", "max_tokens": 64, "tools": TOOLS, "messages": [{"role": "user", "content": text}]}
    req = urllib.request.Request(URL, data=json.dumps(body).encode(), headers={"x-api-key": os.environ.get("KEY", "")})
    return urllib.request.urlopen(req).read()
