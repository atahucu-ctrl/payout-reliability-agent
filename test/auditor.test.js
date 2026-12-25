'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { auditLedger, formatMinor } = require('../src/auditor');
const { guardExplanation, extractNumbers } = require('../src/guard');
const { explainTemplate, explainRogue } = require('../src/explainer');
const { runAudit } = require('../src/pipeline');
const { futureAgiStatus } = require('../src/futureagi');
const { SAMPLES } = require('../src/samples');

test('clean ledger reconciles with zero diff', () => {
  const v = auditLedger(SAMPLES.clean.ledger);
  assert.equal(v.status, 'clean');
  assert.equal(v.diffMinor, '0');
  assert.equal(v.anomalyCount, 0);
});

test('messy sample finds duplicate, missing, fee drift, double refund', () => {
  const v = auditLedger(SAMPLES.messy.ledger);
  const codes = v.anomalies.map((a) => a.code);
  for (const code of ['DUPLICATE_ENTRY', 'MISSING_IN_ACTUAL', 'FEE_DRIFT', 'REFUND_DOUBLE']) {
    assert.ok(codes.includes(code), `expected ${code} in ${codes}`);
  }
});

test('BigInt: one minor unit above 2^53 is detected exactly', () => {
  const v = auditLedger(SAMPLES.big.ledger);
  assert.equal(v.diffMinor, '1');
  assert.equal(v.anomalies[0].code, 'AMOUNT_MISMATCH');
});

test('float amounts are rejected, never silently rounded', () => {
  assert.throws(
    () => auditLedger({ expected: [{ id: 'p1', type: 'payout', amountMinor: 100.5 }], actual: [] }),
    /amountMinor must be an integer string/
  );
  assert.throws(
    () => auditLedger({ expected: [{ id: 'p1', type: 'payout', amountMinor: '10.00' }], actual: [] }),
    /amountMinor must be an integer string/
  );
});

test('formatMinor uses BigInt only', () => {
  assert.equal(formatMinor('123456'), '1,234.56');
  assert.equal(formatMinor('-5'), '-0.05');
  assert.equal(formatMinor('900719925474099301'), '9,007,199,254,740,993.01');
});

test('template explanation passes the claim guard', () => {
  for (const s of Object.values(SAMPLES)) {
    const v = auditLedger(s.ledger);
    const g = guardExplanation(explainTemplate(v), v);
    assert.equal(g.ok, true, `foreign numbers: ${g.foreignNumbers}`);
    assert.ok(g.checkedCount > 0);
  }
});

test('guard catches an invented number', () => {
  const v = auditLedger(SAMPLES.clean.ledger);
  const g = guardExplanation(explainRogue(v), v);
  assert.equal(g.ok, false);
  assert.deepEqual(g.foreignNumbers, ['987654321']);
  assert.equal(g.hallucination_blocked, true);
});

test('guard ignores digits glued to identifiers', () => {
  assert.deepEqual(extractNumbers('entry pay-001 ref ABC123 moved 500 minor units'), ['500']);
});

test('pipeline blocks rogue explainer and regenerates a clean explanation', async () => {
  const r = await runAudit(SAMPLES.messy.ledger, { explainerMode: 'rogue', writeTrace: false });
  assert.equal(r.guard.hallucination_blocked, true);
  assert.equal(r.regenerated, true);
  assert.equal(r.guard.finalOk, true);
  assert.ok(!r.explanation.includes('987654321'));
});

test('pipeline works offline without Future AGI keys', async () => {
  const r = await runAudit(SAMPLES.clean.ledger, { writeTrace: false });
  assert.equal(r.futureAgi.mode, 'offline');
  assert.equal(r.verdict.status, 'clean');
  assert.equal(futureAgiStatus({}).mode, 'offline');
  assert.equal(futureAgiStatus({ FI_API_KEY: 'x', FI_SECRET_KEY: 'y' }).mode, 'adapter-ready');
});
