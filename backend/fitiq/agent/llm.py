"""Optional Azure OpenAI phrasing layer with a numeric-hallucination guard.

The agent always produces a complete, grounded answer from tool outputs. If Azure OpenAI is
configured (AZURE_OPENAI_ENDPOINT, AZURE_OPENAI_API_KEY, AZURE_OPENAI_DEPLOYMENT), the LLM may
rephrase it more conversationally - but if the rewrite contains any number that is not in the
grounded answer, the rewrite is rejected and the grounded answer is used.
"""
from __future__ import annotations

import os
import re

import httpx

SYSTEM = ("You are FitIQ, Pantaloons' fit assistant. Rewrite the DRAFT answer to be warm, concise and clear "
          "(max 90 words). You MUST NOT add, remove or change any number, size label, store name, stock "
          "quantity or probability. Do not invent facts. Keep markdown bold where present.")


def configured() -> bool:
    return all(os.getenv(k) for k in ("AZURE_OPENAI_ENDPOINT", "AZURE_OPENAI_API_KEY", "AZURE_OPENAI_DEPLOYMENT"))


def _numbers(s: str) -> set[str]:
    return set(re.findall(r"\d+(?:\.\d+)?", s))


def polish(draft: str, user_msg: str) -> tuple[str, dict]:
    if not configured():
        return draft, {"llm": "not_configured"}
    try:
        url = (f"{os.environ['AZURE_OPENAI_ENDPOINT'].rstrip('/')}/openai/deployments/"
               f"{os.environ['AZURE_OPENAI_DEPLOYMENT']}/chat/completions?api-version="
               f"{os.getenv('AZURE_OPENAI_API_VERSION', '2024-10-21')}")
        r = httpx.post(url, headers={"api-key": os.environ["AZURE_OPENAI_API_KEY"]}, timeout=8.0, json={
            "messages": [{"role": "system", "content": SYSTEM},
                         {"role": "user", "content": f"Customer asked: {user_msg}\n\nDRAFT:\n{draft}"}],
            "temperature": 0.2, "max_tokens": 220})
        r.raise_for_status()
        out = r.json()["choices"][0]["message"]["content"].strip()
        extra = _numbers(out) - _numbers(draft)
        if extra:
            return draft, {"llm": "rejected", "reason": f"introduced numbers {sorted(extra)}"}
        return out, {"llm": "used"}
    except Exception as e:  # network / quota -> grounded answer
        return draft, {"llm": "error", "reason": str(e)[:120]}
