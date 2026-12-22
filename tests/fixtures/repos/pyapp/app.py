import os

ANTHROPIC = os.environ["ANTHROPIC_API_KEY"]
HF = os.getenv("HUGGINGFACE_API_KEY")
LEVEL = os.environ.get("LOG_LEVEL", "info")
