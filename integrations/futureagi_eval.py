#!/usr/bin/env python3
"""Future AGI faithfulness-eval bridge (optional, needs a real key).

Reads {"metric", "output", "context"} JSON on stdin, prints one JSON line:
{"score": <float|null>, "detail": "..."}.

Setup (per Future AGI docs, https://docs.futureagi.com/docs/sdk/evals/evaluate):
    pip install agent-learning-kit        # older package name: ai-evaluation
    export FI_API_KEY=... FI_SECRET_KEY=...   # from app.futureagi.com

The Node side (src/futureagi.js) only invokes this when both env vars are
set, and treats any failure here as non-fatal: the deterministic claim
guard remains the authority on numbers.
"""
import json
import sys


def main() -> int:
    payload = json.load(sys.stdin)
    try:
        try:
            from fi.alk.evals import evaluate  # current SDK surface
        except ImportError:
            from fi.evals import evaluate  # older ai-evaluation surface
    except ImportError as exc:
        print(json.dumps({"score": None, "detail": f"SDK not installed: {exc}"}))
        return 0
    result = evaluate(
        payload.get("metric", "faithfulness"),
        output=payload["output"],
        context=payload["context"],
    )
    score = getattr(result, "score", None)
    if score is None and isinstance(result, dict):
        score = result.get("score")
    print(json.dumps({"score": score, "detail": "future-agi faithfulness eval"}))
    return 0


if __name__ == "__main__":
    sys.exit(main())
