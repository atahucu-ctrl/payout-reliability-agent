'use strict';
/**
 * Agent pipeline: audit (deterministic) -> explain -> guard -> [Future AGI eval].
 * Every run emits a span-shaped trace (see traces/) so a judge can replay
 * exactly what the agent did, step by step.
 *
 * TraceAI (real tracing) plugs in here: instrument this process with
 *   pip install fi-instrumentation-otel traceai-openai   (Python side), or
 *   @traceai/fi-core + @traceai/openai                    (TypeScript side)
 * and each step below becomes an exported span. Until a Future AGI key is
 * configured, traces are written locally as JSON with the same shape
 * (trace_id, spans[] with name/attributes/status) — labelled honestly as
 * local traces, not claimed as TraceAI output.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { auditLedger } = require('./auditor');
const { explain, explainTemplate } = require('./explainer');
const { guardExplanation } = require('./guard');
const { evaluateWithFutureAgi, futureAgiStatus } = require('./futureagi');

function sha256(s) {
  return crypto.createHash('sha256').update(s).digest('hex');
}

async function runAudit(ledger, { explainerMode = 'template', writeTrace = true, traceDir } = {}) {
  const traceId = crypto.randomUUID();
  const spans = [];
  const step = (name, fn) => {
    const started = Date.now();
    const out = fn();
    spans.push({ name, status: 'ok', durationMs: Date.now() - started });
    return out;
  };

  const inputJson = JSON.stringify(ledger);
  const inputHash = step('hash_input', () => sha256(inputJson));

  const verdict = step('audit_ledger_bigint', () => auditLedger(ledger));

  let explanation = step('explain', () => explain(verdict, { mode: explainerMode }));
  let guard = step('guard_claims', () => guardExplanation(explanation, verdict));
  let regenerated = false;
  if (!guard.ok) {
    // Hallucinated number caught: block the text, regenerate from template.
    spans.push({
      name: 'hallucination_blocked', status: 'blocked',
      attributes: { foreignNumbers: guard.foreignNumbers },
    });
    explanation = step('explain_regenerate_template', () => explainTemplate(verdict));
    const recheck = guardExplanation(explanation, verdict);
    regenerated = true;
    guard = { ...guard, regenerated: true, finalOk: recheck.ok, finalCheckedCount: recheck.checkedCount };
  } else {
    guard = { ...guard, regenerated: false, finalOk: true, finalCheckedCount: guard.checkedCount };
  }

  const futureAgi = await evaluateWithFutureAgi({ explanation, verdict });
  spans.push({ name: 'future_agi_eval', status: futureAgi.mode, attributes: { score: futureAgi.score } });

  const trace = {
    trace_id: traceId,
    service: 'payout-reliability-agent',
    started_at: new Date().toISOString(),
    input_sha256: inputHash,
    explainer_mode: explainerMode,
    future_agi: futureAgiStatus(),
    spans,
    verdict,
    guard,
    explanation,
  };

  let tracePath = null;
  if (writeTrace) {
    const dir = traceDir || path.join(__dirname, '..', 'traces');
    fs.mkdirSync(dir, { recursive: true });
    tracePath = path.join(dir, `${traceId}.json`);
    fs.writeFileSync(tracePath, JSON.stringify(trace, null, 2));
  }

  return { verdict, explanation, guard, regenerated, futureAgi, traceId, inputHash, tracePath };
}

module.exports = { runAudit };
