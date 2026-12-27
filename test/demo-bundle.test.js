'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const { auditLedger } = require('../src/auditor');
const { SAMPLES } = require('../src/samples');

test('browser demo bundle matches src auditor on every sample', () => {
  execFileSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'build-demo.js')]);
  global.window = {};
  delete require.cache[require.resolve('../docs/agent.js')];
  require('../docs/agent.js');
  const A = global.window.PayoutAgent;
  for (const k of Object.keys(SAMPLES)) {
    assert.deepStrictEqual(
      JSON.parse(JSON.stringify(A.auditLedger(SAMPLES[k].ledger))),
      JSON.parse(JSON.stringify(auditLedger(SAMPLES[k].ledger))), k);
    const v = A.auditLedger(SAMPLES[k].ledger);
    assert.strictEqual(A.guardExplanation(A.explain(v, { mode: 'rogue' }), v).hallucination_blocked, true, k);
    assert.strictEqual(A.guardExplanation(A.explain(v), v).ok, true, k);
  }
});
