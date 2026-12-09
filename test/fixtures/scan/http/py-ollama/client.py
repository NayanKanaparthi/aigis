import requests


def ask(text):
    return requests.post("http://localhost:11434/api/chat", json={"model": "llama3", "messages": [{"role": "user", "content": text}]})
