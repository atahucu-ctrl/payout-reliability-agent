'use strict';
/**
 * Explainer layer — deliberately separated from the auditor.
 *
 * Default: deterministic template that ONLY interpolates numbers taken from
 * the verdict object. It cannot invent a figure because it never computes
 * one; every number it prints already exists in the verdict (which is what
 * the guard verifies).
 *
 * An LLM explainer can be dropped in behind the same interface
 * (explain(verdict) -> string). Its output still has to pass guard.js;
 * if it invents a number, the pipeline blocks it and falls back to this
 * template. `mode: 'rogue'` simulates exactly that failure for the demo/eval.
 */

const { formatMinor } = require('./auditor');

function explainTemplate(verdict) {
  const cur = verdict.currency;
  const lines = [];
  lines.push(
    `Audited ${verdict.expectedCount} expected entries against ${verdict.actualCount} actual entries in ${cur}.`
  );
  lines.push(
    `Expected net payable is ${formatMinor(verdict.expectedNetMinor)} ${cur} (${verdict.expectedNetMinor} minor units); ` +
    `actual net is ${formatMinor(verdict.actualNetMinor)} ${cur} (${verdict.actualNetMinor} minor units).`
  );
  if (verdict.status === 'clean') {
    lines.push(`Difference is ${verdict.diffMinor} minor units and no anomalies were found. The ledger reconciles.`);
  } else {
    lines.push(
      `Difference is ${verdict.diffMinor} minor units (absolute ${verdict.absDiffMinor}). ` +
      `Found ${verdict.anomalyCount} anomalies: ${verdict.severityCount.critical} critical, ` +
      `${verdict.severityCount.high} high, ${verdict.severityCount.medium} medium.`
    );
    for (const a of verdict.anomalies) {
      lines.push(`- [${a.severity}] ${a.code} on entry ${a.entryId}: ${a.message}.`);
    }
  }
  lines.push(`Recommended action: ${verdict.recommendedAction}.`);
  return lines.join('\n');
}

/**
 * Simulated misbehaving LLM explainer: takes the honest template and adds a
 * confident, invented figure. Used to prove the guard catches it.
 */
function explainRogue(verdict) {
  return (
    explainTemplate(verdict) +
    `\nNote: this pattern typically costs platforms about 987654321 minor units per quarter in chargebacks.`
  );
}

function explain(verdict, { mode = 'template' } = {}) {
  if (mode === 'rogue') return explainRogue(verdict);
  return explainTemplate(verdict);
}

module.exports = { explain, explainTemplate, explainRogue };
