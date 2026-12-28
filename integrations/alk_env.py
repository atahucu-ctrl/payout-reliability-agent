"""Agent Learning Kit adapter for the Payout RL environment (Track 5).

Honest integration status (28 Dec 2026):
- The environment itself is dependency-free Node (`src/rl-env.js`,
  gym-style reset/step, deterministic BigInt reward). It runs anywhere
  with `npm test` / `npm run rl-eval`, no API key, no network.
- This module exposes the same reset/step surface to Python by driving
  the Node environment over a JSON subprocess bridge, so an Agent
  Learning Kit (pip `agent-learning-kit`, namespace `fi.alk`) harness or
  any Python RL loop can run episodes against it today.
- If `fi.alk` is installed, `alk_available()` reports True and the
  environment can be registered with the kit's simulation surface; the
  hosted RL Environments dashboard run is NOT claimed until it has been
  executed and verified end to end.

Usage:
    from integrations.alk_env import PayoutRLEnv
    env = PayoutRLEnv()
    obs = env.reset(seed=7, difficulty="hard")
    obs, reward, done, info = env.step({"type": "submit",
                                       "explanation": "Hold payout."})
"""
from __future__ import annotations

import json
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

_BRIDGE = """
const { PayoutRLEnv } = require(process.argv[1] + '/src/rl-env.js');
const env = new PayoutRLEnv();
let buf = '';
process.stdin.on('data', (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf('\\n')) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1);
    if (!line.trim()) continue;
    const req = JSON.parse(line);
    try {
      let out;
      if (req.op === 'reset') out = { observation: env.reset(req.seed, req.difficulty) };
      else if (req.op === 'step') out = env.step(req.action);
      else throw new Error('unknown op ' + req.op);
      process.stdout.write(JSON.stringify({ ok: true, ...out }) + '\\n');
    } catch (e) {
      process.stdout.write(JSON.stringify({ ok: false, error: String(e.message || e) }) + '\\n');
    }
  }
});
"""


def alk_available() -> bool:
    """True when Future AGI Agent Learning Kit is installed (fi.alk)."""
    try:
        import fi.alk  # noqa: F401
        return True
    except Exception:
        return False


class PayoutRLEnv:
    """Python reset/step surface over src/rl-env.js (single source of truth)."""

    def __init__(self) -> None:
        self._proc = subprocess.Popen(
            ["node", "-e", _BRIDGE, str(ROOT)],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            text=True,
        )

    def _call(self, req: dict) -> dict:
        assert self._proc.stdin and self._proc.stdout
        self._proc.stdin.write(json.dumps(req) + "\n")
        self._proc.stdin.flush()
        line = self._proc.stdout.readline()
        if not line:
            raise RuntimeError("rl-env bridge closed unexpectedly")
        out = json.loads(line)
        if not out.get("ok"):
            raise RuntimeError(out.get("error", "rl-env bridge error"))
        return out

    def reset(self, seed: int = 1, difficulty: str = "easy") -> dict:
        return self._call({"op": "reset", "seed": seed, "difficulty": difficulty})["observation"]

    def step(self, action: dict):
        out = self._call({"op": "step", "action": action})
        return out["observation"], out["reward"], out["done"], out["info"]

    def close(self) -> None:
        if self._proc.poll() is None:
            self._proc.terminate()

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        self.close()


if __name__ == "__main__":
    print("agent-learning-kit (fi.alk) installed:", alk_available())
    with PayoutRLEnv() as env:
        obs = env.reset(seed=7, difficulty="hard")
        print("hard episode:", len(obs["expected"]), "expected entries, pass bar", obs["passBar"])
        _, reward, done, info = env.step(
            {"type": "submit", "explanation": "Ledger looks clean. Release payout."}
        )
        print("idle agent reward:", reward, "done:", done, "pass:", info["pass"])
