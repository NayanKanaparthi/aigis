import os
import urllib.request

BASE = os.environ.get("LLM_BASE_URL")


def ask(payload):
    req = urllib.request.Request(BASE + "/v1/chat/completions", data=payload)
    return urllib.request.urlopen(req).read()
