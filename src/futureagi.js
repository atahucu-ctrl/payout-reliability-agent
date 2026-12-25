'use strict';
/**
 * Future AGI adapter (evaluate / guard / observe).
 *
 * Honest status:
 * - LIVE today, no key needed: the deterministic claim guard (guard.js) and
 *   the local eval harness (eval/run-eval.js) measure numeric hallucination.
 * - ADAPTER, needs a real key: when FI_API_KEY + FI_SECRET_KEY are set, this
 *   module calls the official Python SDK bridge in
 *   integrations/futureagi_eval.py, which runs
 *     from fi.alk.evals import evaluate   (newer SDK; falls back to fi.evals)
 *     evaluate("faithfulness", output=explanation, context=verdict_json)
 *   Install: pip install agent-learning-kit   (older name: ai-evaluation)
 *   Docs: https://docs.futureagi.com/docs/sdk/evals/evaluate
 *
 * The adapter NEVER blocks or breaks the audit: missing key, missing SDK, or
 * a network error returns a clearly-labelled offline/error result and the
 * deterministic guard remains the authority. Keys are read from the
 * environment only — never hardcoded, never logged.
 */

const { spawn } = require('node:child_process');
const path = require('node:path');

function futureAgiStatus(env = process.env) {
  const hasKey = Boolean(env.FI_API_KEY && env.FI_SECRET_KEY);
  return {
    configured: hasKey,
    mode: hasKey ? 'adapter-ready' : 'offline',
    detail: hasKey
      ? 'FI_API_KEY/FI_SECRET_KEY present; faithfulness eval will run via the Python SDK bridge'
      : 'FI_API_KEY/FI_SECRET_KEY not set; running offline with the deterministic claim guard only',
  };
}

/**
 * Run Future AGI faithfulness evaluation if configured.
 * Resolves (never rejects) to { mode, score?, detail }.
 */
function evaluateWithFutureAgi({ explanation, verdict }, env = process.env) {
  const status = futureAgiStatus(env);
  if (!status.configured) {
    return Promise.resolve({ mode: 'offline', score: null, detail: status.detail });
  }
  const bridge = path.join(__dirname, '..', 'integrations', 'futureagi_eval.py');
  const payload = JSON.stringify({
    metric: 'faithfulness',
    output: explanation,
    context: JSON.stringify(verdict),
  });
  return new Promise((resolve) => {
    let out = '';
    let err = '';
    let child;
    try {
      child = spawn(env.FI_PYTHON || 'python3', [bridge], { env, timeout: 60000 });
    } catch (e) {
      return resolve({ mode: 'adapter_error', score: null, detail: String(e.message || e) });
    }
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', (e) => resolve({ mode: 'adapter_error', score: null, detail: String(e.message || e) }));
    child.on('close', (code) => {
      try {
        const parsed = JSON.parse(out.trim().split('\n').pop());
        resolve({ mode: 'future_agi', score: parsed.score ?? null, detail: parsed.detail || 'ok', raw: parsed });
      } catch {
        resolve({
          mode: 'adapter_error', score: null,
          detail: `bridge exited ${code}: ${(err || out).slice(0, 300)}`,
        });
      }
    });
    child.stdin.end(payload);
  });
}

module.exports = { futureAgiStatus, evaluateWithFutureAgi };
