"""Module docstring.

Old version did `import openai` and passed tools=[...] and stored the user email.
"""
# import openai
# from anthropic import Anthropic
# client.messages.create(tools=[x], email=y)

TEXT = "import openai; client.chat.completions.create(tools=[], email='a@b.c')"
OTHER = 'require("openai") and tools= and a phone number and diagnosis'
NOTE = """
import anthropic
@app.post("/chat")
card_number = 1
"""


def add(a, b):
    # fetch(url) and import chromadb are only words here
    return a + b
