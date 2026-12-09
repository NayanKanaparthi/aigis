from flask import Flask

app = Flask(__name__)


@app.post("/v1/messages")
def messages():
    return {"ok": True}
