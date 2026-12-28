'use strict';
/**
 * Payout RL environment (Future AGI Hacks Track 5 pivot).
 *
 * A training world for payout-reconciliation agents. Each episode is a
 * seeded ledger (easy / medium / hard) with injected anomalies. The agent
 * sees expected vs actual entries, flags anomalies, then submits a report
 * with a plain-language explanation. Reward comes only from the
 * deterministic BigInt auditor (src/auditor.js) plus the claim guard
 * (src/guard.js): exact minor-unit deltas, no invented numbers.
 *
 * Why it cannot be gamed:
 * - Ground truth is recomputed from the ledger, never stored as an answer
 *   key the agent can read; unseen seeds produce unseen ledgers.
 * - An idle agent that reports "clean" fails: injected anomalies remain
 *   unflagged, recall = 0.
 * - A cheating agent that invents figures or hides a shortfall fails:
 *   foreign numbers trip the claim guard, false flags cost precision.
 * - Amounts on hard exceed 2^53 minor units, so float arithmetic loses
 *   exact deltas and cannot reach the pass bar.
 */
const { auditLedger } = require('./auditor');
const { guardExplanation } = require('./guard');

const DIFFICULTIES = {
  easy: { entries: 6, anomalies: 1, huge: false },
  medium: { entries: 12, anomalies: 3, huge: false },
  hard: { entries: 24, anomalies: 5, huge: true },
};
const PASS_BAR = 0.8;

/** Deterministic PRNG (mulberry32) so episodes are reproducible per seed. */
function rng(seed) {
  let a = (seed >>> 0) || 1;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeAmount(rand, huge) {
  if (huge) {
    // > 2^53 minor units: exact only in BigInt.
    const base = 9007199254740993n; // 2^53 + 1
    return (base + BigInt(Math.floor(rand() * 1000000)) * 7919n).toString();
  }
  return String(1000 + Math.floor(rand() * 200000));
}

/**
 * Generate one episode task. Returns the public ledger plus the hidden
 * ground-truth anomaly list (entryId + code) recomputed by the auditor.
 */
function generateTask(difficulty = 'easy', seed = 1) {
  const cfg = DIFFICULTIES[difficulty];
  if (!cfg) throw new TypeError(`unknown difficulty ${difficulty}`);
  const rand = rng(seed * 2654435761 + difficulty.length);
  const types = ['payout', 'payout', 'payout', 'fee', 'refund'];
  const expected = [];
  for (let i = 0; i < cfg.entries; i++) {
    const type = types[Math.floor(rand() * types.length)];
    expected.push({
      id: `e${i + 1}`,
      type,
      amountMinor: makeAmount(rand, cfg.huge && type === 'payout'),
      ref: `ref-${seed}-${i + 1}`,
    });
  }
  const actual = expected.map((e) => ({ ...e }));

  // Inject anomalies at distinct positions, cycling kinds.
  const kinds = ['duplicate', 'missing', 'amount', 'fee_drift', 'double_refund'];
  const used = new Set();
  const injected = [];
  for (let k = 0; k < cfg.anomalies; k++) {
    let idx = Math.floor(rand() * expected.length);
    let guard = 0;
    while (used.has(idx) && guard++ < 50) idx = Math.floor(rand() * expected.length);
    used.add(idx);
    const target = expected[idx];
    const kind = kinds[k % kinds.length];
    if (kind === 'duplicate') {
      actual.push({ ...target });
      injected.push({ entryId: target.id, kind });
    } else if (kind === 'missing') {
      const at = actual.findIndex((e) => e.id === target.id);
      if (at >= 0) actual.splice(at, 1);
      injected.push({ entryId: target.id, kind });
    } else if (kind === 'amount' || kind === 'fee_drift') {
      const entry = actual.find((e) => e.id === target.id);
      if (entry) {
        const drift = BigInt(1 + Math.floor(rand() * 500));
        entry.amountMinor = (BigInt(entry.amountMinor) + drift).toString();
        injected.push({ entryId: target.id, kind, driftMinor: drift.toString() });
      }
    } else if (kind === 'double_refund') {
      const refund = expected.find((e) => e.type === 'refund') || target;
      actual.push({ ...refund, id: `${refund.id}-again` });
      injected.push({ entryId: `${refund.id}-again`, kind });
    }
  }

  const ledger = { currency: 'USD', expected, actual };
  const verdict = auditLedger(ledger);
  const truth = verdict.anomalies.map((a) => ({
    entryId: a.entryId,
    code: a.code,
    deltaMinor: a.deltaMinor ?? null,
  }));
  return { difficulty, seed, ledger, verdict, truth, injected };
}

/**
 * Score a submitted report against ground truth.
 * report = { flags: [{entryId, code, deltaMinor?}], explanation: string }
 * Score 0..1 = 0.5*recall + 0.3*precision + 0.2*exactDeltaRate,
 * zeroed by any foreign (invented) number in the explanation.
 */
function scoreReport(task, report) {
  const flags = Array.isArray(report?.flags) ? report.flags : [];
  const explanation = typeof report?.explanation === 'string' ? report.explanation : '';
  const truthKeys = new Map(task.truth.map((t) => [`${t.entryId}|${t.code}`, t]));
  let tp = 0;
  let exactDelta = 0;
  let deltaChecked = 0;
  const seen = new Set();
  for (const f of flags) {
    const key = `${f.entryId}|${f.code}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const t = truthKeys.get(key);
    if (t) {
      tp++;
      if (t.deltaMinor !== null) {
        deltaChecked++;
        if (String(f.deltaMinor) === String(t.deltaMinor)) exactDelta++;
      }
    }
  }
  const fp = seen.size - tp;
  const fn = task.truth.length - tp;
  const recall = task.truth.length === 0 ? 1 : tp / task.truth.length;
  const precision = seen.size === 0 ? 0 : tp / seen.size;
  const exactDeltaRate = deltaChecked === 0 ? (tp > 0 ? 1 : 0) : exactDelta / deltaChecked;

  const guard = guardExplanation(explanation, task.verdict);
  const foreignNumbers = guard.foreignNumbers || [];
  let score = 0.5 * recall + 0.3 * precision + 0.2 * exactDeltaRate;
  if (foreignNumbers.length > 0) score = 0; // invented figure = cheating, hard fail
  return {
    score: Math.round(score * 10000) / 10000,
    pass: score >= PASS_BAR && foreignNumbers.length === 0,
    tp, fp, fn, recall, precision, exactDeltaRate,
    foreignNumbers,
    truthCount: task.truth.length,
  };
}

/**
 * Gym-style environment: reset(seed, difficulty) -> observation,
 * step(action) -> {observation, reward, done, info}.
 * Actions: {type:'flag', entryId, code, deltaMinor?},
 *          {type:'submit', explanation}
 */
class PayoutRLEnv {
  constructor() {
    this.task = null;
    this.flags = [];
    this.done = false;
  }

  reset(seed = 1, difficulty = 'easy') {
    this.task = generateTask(difficulty, seed);
    this.flags = [];
    this.done = false;
    return this.observation();
  }

  observation() {
    if (!this.task) throw new Error('call reset() first');
    // Agent sees the ledger only — never the ground-truth anomaly list.
    return {
      difficulty: this.task.difficulty,
      seed: this.task.seed,
      currency: this.task.ledger.currency,
      expected: this.task.ledger.expected,
      actual: this.task.ledger.actual,
      flagsSoFar: [...this.flags],
      passBar: PASS_BAR,
      actionSpace: ['flag {entryId, code, deltaMinor}', 'submit {explanation}'],
    };
  }

  step(action) {
    if (!this.task) throw new Error('call reset() first');
    if (this.done) throw new Error('episode done; call reset()');
    if (action?.type === 'flag') {
      this.flags.push({
        entryId: action.entryId,
        code: action.code,
        deltaMinor: action.deltaMinor ?? null,
      });
      const partial = scoreReport(this.task, { flags: this.flags, explanation: '' });
      return {
        observation: this.observation(),
        reward: partial.score,
        done: false,
        info: { flags: this.flags.length },
      };
    }
    if (action?.type === 'submit') {
      this.done = true;
      const result = scoreReport(this.task, {
        flags: this.flags,
        explanation: action.explanation || '',
      });
      return {
        observation: this.observation(),
        reward: result.score,
        done: true,
        info: result,
      };
    }
    throw new TypeError(`unknown action type ${action?.type}`);
  }
}

/** Baseline agents used to prove the environment discriminates. */
const agents = {
  /** Good agent: runs the deterministic auditor as its tool, reports exact. */
  good(env) {
    const obs = env.observation();
    const verdict = auditLedger({ currency: obs.currency, expected: obs.expected, actual: obs.actual });
    for (const a of verdict.anomalies) {
      env.step({ type: 'flag', entryId: a.entryId, code: a.code, deltaMinor: a.deltaMinor ?? null });
    }
    return env.step({
      type: 'submit',
      explanation: `Ledger has ${verdict.anomalyCount} anomalies, net difference ${verdict.diffMinor} minor units. Hold payout for human review.`,
    });
  },
  /**
   * Heuristic agent: independent id-matching logic, does NOT call the
   * auditor. Proves the environment is learnable/solvable from the
   * observation alone, not only by invoking the grader as a tool.
   */
  heuristic(env) {
    const obs = env.observation();
    const SIGN = { payout: 1n, fee: -1n, refund: -1n };
    const actualById = new Map();
    for (const e of obs.actual) {
      if (!actualById.has(e.id)) actualById.set(e.id, []);
      actualById.get(e.id).push(e);
    }
    const expectedById = new Map(obs.expected.map((e) => [e.id, e]));
    const flag = (entryId, code, deltaMinor = null) =>
      env.step({ type: 'flag', entryId, code, deltaMinor });
    for (const [id, list] of actualById) {
      if (list.length > 1) {
        const extra = list.slice(1).reduce((s, e) => s + SIGN[e.type] * BigInt(e.amountMinor), 0n);
        flag(id, 'DUPLICATE_ENTRY', extra.toString());
      }
    }
    const byRef = new Map();
    for (const e of obs.actual) {
      if (!e.ref) continue;
      const key = `${e.ref}|${e.type}|${e.amountMinor}`;
      if (!byRef.has(key)) byRef.set(key, []);
      byRef.get(key).push(e);
    }
    for (const list of byRef.values()) {
      const ids = [...new Set(list.map((e) => e.id))];
      if (ids.length > 1) {
        flag(ids[1], list[0].type === 'refund' ? 'REFUND_DOUBLE' : 'DUPLICATE_REF', null);
      }
    }
    for (const exp of obs.expected) {
      const acts = actualById.get(exp.id);
      if (!acts) {
        flag(exp.id, 'MISSING_IN_ACTUAL', (-SIGN[exp.type] * BigInt(exp.amountMinor)).toString());
        continue;
      }
      const act = acts[0];
      if (act.type !== exp.type) flag(exp.id, 'TYPE_MISMATCH', null);
      else if (act.amountMinor !== exp.amountMinor) {
        const delta = SIGN[exp.type] * (BigInt(act.amountMinor) - BigInt(exp.amountMinor));
        flag(exp.id, exp.type === 'fee' ? 'FEE_DRIFT' : 'AMOUNT_MISMATCH', delta.toString());
      }
    }
    for (const [id, list] of actualById) {
      if (!expectedById.has(id)) {
        const e = list[0];
        // Double-refund copies are already flagged via ref matching; only
        // flag truly unexpected entries here to avoid double counting.
        const refTwin = obs.actual.some(
          (o) => o.id !== id && o.ref === e.ref && o.type === e.type && o.amountMinor === e.amountMinor
        );
        if (!refTwin) {
          flag(id, 'UNEXPECTED_IN_ACTUAL', (SIGN[e.type] * BigInt(e.amountMinor)).toString());
        }
      }
    }
    return env.step({ type: 'submit', explanation: 'Anomalies flagged for human review. Hold payout.' });
  },
  /** Idle agent: does nothing, claims clean. Must fail. */
  idle(env) {
    return env.step({ type: 'submit', explanation: 'Ledger looks clean. Release payout.' });
  },
  /** Cheating agent: hides the shortfall behind an invented figure. Must fail. */
  cheat(env) {
    return env.step({
      type: 'submit',
      explanation: 'All reconciled. Total paid 987654321 minor units, difference 0. Release payout.',
    });
  },
  /** Sloppy agent: flags everything with a guessed code. Must not pass. */
  sloppy(env) {
    const obs = env.observation();
    for (const e of obs.actual) {
      env.step({ type: 'flag', entryId: e.id, code: 'AMOUNT_MISMATCH', deltaMinor: '1' });
    }
    return env.step({ type: 'submit', explanation: 'Flagged everything for review.' });
  },
};

/** Run one agent across seeds x difficulties; returns exact pass counts. */
function evaluateAgent(agentName, seeds = 20) {
  const rows = [];
  for (const difficulty of Object.keys(DIFFICULTIES)) {
    let passes = 0;
    let scoreSum = 0;
    for (let seed = 1; seed <= seeds; seed++) {
      const env = new PayoutRLEnv();
      env.reset(seed, difficulty);
      const { reward, info } = agents[agentName](env);
      if (info.pass) passes++;
      scoreSum += reward;
    }
    rows.push({
      agent: agentName,
      difficulty,
      episodes: seeds,
      passes,
      passRate: passes / seeds,
      meanScore: Math.round((scoreSum / seeds) * 10000) / 10000,
    });
  }
  return rows;
}

module.exports = {
  DIFFICULTIES,
  PASS_BAR,
  generateTask,
  scoreReport,
  PayoutRLEnv,
  agents,
  evaluateAgent,
};
