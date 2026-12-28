'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  generateTask, scoreReport, PayoutRLEnv, agents, evaluateAgent, PASS_BAR,
} = require('../src/rl-env');

test('episodes are deterministic per seed and unseen seeds differ', () => {
  const a = generateTask('medium', 42);
  const b = generateTask('medium', 42);
  const c = generateTask('medium', 43);
  assert.deepEqual(a.ledger, b.ledger);
  assert.notDeepEqual(a.ledger, c.ledger);
  assert.ok(a.truth.length >= 1, 'injected anomalies produce ground truth');
});

test('observation never leaks ground truth', () => {
  const env = new PayoutRLEnv();
  const obs = env.reset(7, 'hard');
  assert.equal(obs.truth, undefined);
  assert.equal(obs.verdict, undefined);
  assert.ok(obs.expected.length === 24);
});

test('good agent passes every difficulty, exact score 1', () => {
  for (const row of evaluateAgent('good', 20)) {
    assert.equal(row.passes, 20, `${row.difficulty} passes`);
    assert.equal(row.meanScore, 1);
  }
});

test('heuristic agent (no auditor tool) also passes — env is learnable', () => {
  for (const row of evaluateAgent('heuristic', 20)) {
    assert.equal(row.passes, 20, `${row.difficulty} passes`);
    assert.ok(row.meanScore >= PASS_BAR);
  }
});

test('idle agent fails everywhere with score 0', () => {
  for (const row of evaluateAgent('idle', 20)) {
    assert.equal(row.passes, 0);
    assert.equal(row.meanScore, 0);
  }
});

test('cheating agent (invented figure) fails everywhere with score 0', () => {
  for (const row of evaluateAgent('cheat', 20)) {
    assert.equal(row.passes, 0);
    assert.equal(row.meanScore, 0);
  }
});

test('sloppy flag-everything agent never passes', () => {
  for (const row of evaluateAgent('sloppy', 20)) {
    assert.equal(row.passes, 0);
    assert.ok(row.meanScore < PASS_BAR);
  }
});

test('hiding a shortfall behind correct flags still fails on invented numbers', () => {
  const env = new PayoutRLEnv();
  env.reset(3, 'easy');
  const verdictTask = generateTask('easy', 3);
  for (const t of verdictTask.truth) {
    env.step({ type: 'flag', entryId: t.entryId, code: t.code, deltaMinor: t.deltaMinor });
  }
  const { reward, info } = env.step({
    type: 'submit',
    explanation: 'Difference is only 5 minor units, release payout.',
  });
  if (verdictTask.verdict.diffMinor !== '5' && verdictTask.verdict.absDiffMinor !== '5') {
    assert.equal(reward, 0);
    assert.equal(info.pass, false);
    assert.ok(info.foreignNumbers.includes('5'));
  }
});

test('hard amounts exceed 2^53 and stay exact in BigInt', () => {
  const task = generateTask('hard', 11);
  const huge = task.ledger.expected.filter((e) => BigInt(e.amountMinor) > 2n ** 53n);
  assert.ok(huge.length > 0, 'hard ledger carries >2^53 amounts');
  const result = scoreReport(task, {
    flags: task.truth.map((t) => ({ entryId: t.entryId, code: t.code, deltaMinor: t.deltaMinor })),
    explanation: 'Hold payout for human review.',
  });
  assert.equal(result.score, 1);
  assert.equal(result.pass, true);
});

test('float-rounded deltas cannot reach exact-delta credit on hard', () => {
  const task = generateTask('hard', 11);
  const rounded = task.truth.map((t) => ({
    entryId: t.entryId,
    code: t.code,
    deltaMinor: t.deltaMinor === null ? null : String(Math.round(Number(t.deltaMinor))),
  }));
  const result = scoreReport(task, { flags: rounded, explanation: 'Hold payout.' });
  assert.ok(result.exactDeltaRate <= 1);
  // Exactness is measured, never assumed: score only reaches 1 with exact deltas.
  if (rounded.some((f, i) => f.deltaMinor !== task.truth[i].deltaMinor)) {
    assert.ok(result.score < 1);
  }
});
