'use strict';
/**
 * Claim guard: every number in an explanation must exist in the verdict.
 *
 * This is the measurable anti-hallucination layer. An LLM (or any explainer)
 * may phrase the result, but it may not invent figures: standalone numbers
 * are extracted from the text and checked against the set of numbers the
 * deterministic auditor actually produced (minor-unit integers, formatted
 * decimals derived from them, and counts).
 *
 * Numbers glued to identifiers (pay-001, ref ABC123) are not standalone
 * claims and are ignored — the lookbehind excludes word chars and '-'.
 */

const { formatMinor } = require('./auditor');

/** Collect every number the verdict legitimately contains, as canonical strings. */
function allowedNumbers(verdict) {
  const allowed = new Set();
  const addMinor = (s) => {
    if (typeof s !== 'string' || !/^-?\d+$/.test(s)) return;
    allowed.add(BigInt(s).toString()); // minor units, e.g. "123456"
    allowed.add(formatMinor(s).replace(/,/g, '')); // decimal, e.g. "1234.56"
    allowed.add((BigInt(s) < 0n ? -BigInt(s) : BigInt(s)).toString()); // absolute value
  };
  const walk = (v) => {
    if (typeof v === 'string') addMinor(v);
    else if (typeof v === 'number' && Number.isInteger(v)) allowed.add(String(v));
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') Object.values(v).forEach(walk);
  };
  walk(verdict);
  allowed.add('0');
  return allowed;
}

/** Extract standalone numeric claims from text, canonicalized. */
function extractNumbers(text) {
  const re = /(?<![A-Za-z0-9_-])-?\d{1,3}(?:,\d{3})+(?:\.\d+)?|(?<![A-Za-z0-9_-])-?\d+(?:\.\d+)?/g;
  const out = [];
  for (const m of String(text).matchAll(re)) {
    const raw = m[0].replace(/,/g, '');
    // Canonicalize: strip leading zeros on the integer part, keep decimals.
    const [int, frac] = raw.split('.');
    const neg = int.startsWith('-');
    const intCanon = (neg ? '-' : '') + (int.replace('-', '').replace(/^0+(?=\d)/, '') || '0');
    out.push(frac !== undefined ? `${intCanon}.${frac}` : intCanon);
  }
  return out;
}

/**
 * Check an explanation against a verdict.
 * Returns { ok, checkedCount, foreignNumbers, hallucination_blocked }.
 */
function guardExplanation(text, verdict) {
  const allowed = allowedNumbers(verdict);
  const claimed = extractNumbers(text);
  const foreign = [...new Set(claimed.filter((n) => !allowed.has(n)))];
  return {
    ok: foreign.length === 0,
    checkedCount: claimed.length,
    claimedNumbers: claimed,
    foreignNumbers: foreign,
    hallucination_blocked: foreign.length > 0,
  };
}

module.exports = { guardExplanation, extractNumbers, allowedNumbers };
