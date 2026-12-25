'use strict';
/**
 * Deterministic payout-ledger auditor — the ground truth.
 *
 * All money is integer minor units (cents) handled as BigInt end to end.
 * No float ever touches an amount, so values above 2^53 stay exact.
 *
 * Input shape:
 * {
 *   currency: "USD",
 *   expected: [{ id, type: "payout"|"fee"|"refund", amountMinor: "12345", ref?, currency? }],
 *   actual:   [ same ]
 * }
 * amountMinor must be a decimal integer string (JSON numbers are rejected:
 * they may already have lost precision before reaching us).
 *
 * Net payable = payouts - fees - refunds.
 */

const TYPES = new Set(['payout', 'fee', 'refund']);
const SIGN = { payout: 1n, fee: -1n, refund: -1n };

function parseAmountMinor(value, where) {
  if (typeof value !== 'string' || !/^-?\d+$/.test(value.trim())) {
    throw new TypeError(
      `${where}: amountMinor must be an integer string in minor units, got ${JSON.stringify(value)}`
    );
  }
  return BigInt(value.trim());
}

function normalizeEntries(list, side) {
  if (!Array.isArray(list)) throw new TypeError(`${side} must be an array`);
  return list.map((e, i) => {
    if (!e || typeof e !== 'object') throw new TypeError(`${side}[${i}] must be an object`);
    if (typeof e.id !== 'string' || !e.id) throw new TypeError(`${side}[${i}].id must be a non-empty string`);
    if (!TYPES.has(e.type)) throw new TypeError(`${side}[${i}].type must be payout|fee|refund, got ${JSON.stringify(e.type)}`);
    return {
      id: e.id,
      type: e.type,
      amountMinor: parseAmountMinor(e.amountMinor, `${side}[${i}] (${e.id})`),
      ref: typeof e.ref === 'string' ? e.ref : null,
      currency: typeof e.currency === 'string' ? e.currency : null,
    };
  });
}

function totals(entries) {
  const byType = { payout: 0n, fee: 0n, refund: 0n };
  let net = 0n;
  for (const e of entries) {
    byType[e.type] += e.amountMinor;
    net += SIGN[e.type] * e.amountMinor;
  }
  return { byType, net };
}

function auditLedger(input) {
  if (!input || typeof input !== 'object') throw new TypeError('ledger must be an object');
  const currency = typeof input.currency === 'string' && input.currency ? input.currency : 'USD';
  const expected = normalizeEntries(input.expected ?? [], 'expected');
  const actual = normalizeEntries(input.actual ?? [], 'actual');
  const anomalies = [];
  const add = (code, severity, entryId, message, extra = {}) =>
    anomalies.push({ code, severity, entryId, message, ...extra });

  // Per-entry sanity: non-positive amounts and currency drift.
  for (const [side, list] of [['expected', expected], ['actual', actual]]) {
    for (const e of list) {
      if (e.amountMinor <= 0n) {
        add('NON_POSITIVE_AMOUNT', 'high', e.id,
          `${side} entry ${e.id} has non-positive amount ${e.amountMinor} minor units`,
          { side, actualMinor: e.amountMinor.toString() });
      }
      if (e.currency && e.currency !== currency) {
        add('CURRENCY_MISMATCH', 'high', e.id,
          `${side} entry ${e.id} is in ${e.currency}, ledger currency is ${currency}`,
          { side });
      }
    }
  }

  // Duplicate ids inside actual (paid twice under the same id).
  const actualById = new Map();
  for (const e of actual) {
    if (!actualById.has(e.id)) actualById.set(e.id, []);
    actualById.get(e.id).push(e);
  }
  for (const [id, list] of actualById) {
    if (list.length > 1) {
      const extra = list.slice(1).reduce((s, e) => s + SIGN[e.type] * e.amountMinor, 0n);
      add('DUPLICATE_ENTRY', 'critical', id,
        `actual entry ${id} appears ${list.length} times; extra copies move net by ${extra} minor units`,
        { occurrences: list.length, deltaMinor: extra.toString() });
    }
  }

  // Duplicate business reference: same ref+type+amount under different ids.
  // Refunds get their own code because a double refund claws money back twice.
  const byRefKey = new Map();
  for (const e of actual) {
    if (!e.ref) continue;
    const key = `${e.ref}|${e.type}|${e.amountMinor}`;
    if (!byRefKey.has(key)) byRefKey.set(key, []);
    byRefKey.get(key).push(e);
  }
  for (const list of byRefKey.values()) {
    const ids = [...new Set(list.map((e) => e.id))];
    if (ids.length > 1) {
      const e = list[0];
      const code = e.type === 'refund' ? 'REFUND_DOUBLE' : 'DUPLICATE_REF';
      add(code, 'critical', ids[1],
        `${e.type} ref ${e.ref} for ${e.amountMinor} minor units appears under ids ${ids.join(', ')}`,
        { entryIds: ids, actualMinor: e.amountMinor.toString() });
    }
  }

  // Expected vs actual, matched by id (first occurrence wins for comparison;
  // extra copies are already flagged above).
  const expectedById = new Map(expected.map((e) => [e.id, e]));
  for (const exp of expected) {
    const acts = actualById.get(exp.id);
    if (!acts) {
      add('MISSING_IN_ACTUAL', 'critical', exp.id,
        `expected ${exp.type} ${exp.id} (${exp.amountMinor} minor units) never arrived in actual`,
        { expectedMinor: exp.amountMinor.toString(), deltaMinor: (-SIGN[exp.type] * exp.amountMinor).toString() });
      continue;
    }
    const act = acts[0];
    if (act.type !== exp.type) {
      add('TYPE_MISMATCH', 'high', exp.id,
        `entry ${exp.id} expected type ${exp.type} but actual type is ${act.type}`,
        { expectedMinor: exp.amountMinor.toString(), actualMinor: act.amountMinor.toString() });
    } else if (act.amountMinor !== exp.amountMinor) {
      const delta = SIGN[exp.type] * (act.amountMinor - exp.amountMinor);
      add(exp.type === 'fee' ? 'FEE_DRIFT' : 'AMOUNT_MISMATCH',
        exp.type === 'fee' ? 'medium' : 'high', exp.id,
        `${exp.type} ${exp.id} expected ${exp.amountMinor} minor units, actual ${act.amountMinor}, net delta ${delta}`,
        { expectedMinor: exp.amountMinor.toString(), actualMinor: act.amountMinor.toString(), deltaMinor: delta.toString() });
    }
  }
  for (const [id, list] of actualById) {
    if (!expectedById.has(id)) {
      const e = list[0];
      add('UNEXPECTED_IN_ACTUAL', 'high', id,
        `actual ${e.type} ${id} (${e.amountMinor} minor units) has no expected counterpart`,
        { actualMinor: e.amountMinor.toString(), deltaMinor: (SIGN[e.type] * e.amountMinor).toString() });
    }
  }

  const expT = totals(expected);
  const actT = totals(actual);
  const diff = actT.net - expT.net;
  const severityCount = { critical: 0, high: 0, medium: 0, low: 0 };
  for (const a of anomalies) severityCount[a.severity] = (severityCount[a.severity] || 0) + 1;

  const verdict = {
    currency,
    status: anomalies.length === 0 && diff === 0n ? 'clean' : 'anomalies_found',
    expectedCount: expected.length,
    actualCount: actual.length,
    anomalyCount: anomalies.length,
    severityCount,
    expectedNetMinor: expT.net.toString(),
    actualNetMinor: actT.net.toString(),
    diffMinor: diff.toString(),
    absDiffMinor: (diff < 0n ? -diff : diff).toString(),
    expectedByTypeMinor: {
      payout: expT.byType.payout.toString(),
      fee: expT.byType.fee.toString(),
      refund: expT.byType.refund.toString(),
    },
    actualByTypeMinor: {
      payout: actT.byType.payout.toString(),
      fee: actT.byType.fee.toString(),
      refund: actT.byType.refund.toString(),
    },
    anomalies,
    // Human action is always required before money moves; the agent never pays.
    recommendedAction: anomalies.length === 0
      ? 'none — ledger reconciles; a human may release payout'
      : 'hold payout and route anomalies to a human reviewer',
  };
  return verdict;
}

/** Format minor units as a decimal string using BigInt only. e.g. "123456" -> "1,234.56" */
function formatMinor(minorStr, decimals = 2) {
  let v = BigInt(minorStr);
  const neg = v < 0n;
  if (neg) v = -v;
  const base = 10n ** BigInt(decimals);
  const whole = (v / base).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const frac = (v % base).toString().padStart(decimals, '0');
  return `${neg ? '-' : ''}${whole}.${frac}`;
}

module.exports = { auditLedger, formatMinor, parseAmountMinor };
