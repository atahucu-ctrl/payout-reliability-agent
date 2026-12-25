'use strict';
/**
 * Eval harness: runs the full pipeline over eval/dataset.json and measures
 *  - verdict correctness (status, exact diff, expected anomaly codes)
 *  - numeric hallucination rate of the FINAL explanation (target: 0)
 *  - guard behaviour against a rogue explainer that invents a number
 * Writes eval-results.json next to this file. Exit code 1 on any failure.
 */

const fs = require('node:fs');
const path = require('node:path');
const { runAudit } = require('../src/pipeline');
const { guardExplanation } = require('../src/guard');
const { explainRogue } = require('../src/explainer');
const { auditLedger } = require('../src/auditor');

async function main() {
  const dataset = JSON.parse(fs.readFileSync(path.join(__dirname, 'dataset.json'), 'utf8'));
  const cases = [];
  let totalClaimed = 0;
  let totalForeignFinal = 0;

  for (const c of dataset) {
    const r = await runAudit(c.ledger, { writeTrace: false });
    const codes = r.verdict.anomalies.map((a) => a.code);
    const checks = {
      status: r.verdict.status === c.expect.status,
      diffMinor: r.verdict.diffMinor === c.expect.diffMinor,
      codes: c.expect.codes.every((code) => codes.includes(code)),
      guardFinalOk: r.guard.finalOk === true,
    };
    const finalGuard = guardExplanation(r.explanation, r.verdict);
    totalClaimed += finalGuard.checkedCount;
    totalForeignFinal += finalGuard.foreignNumbers.length;
    cases.push({
      name: c.name,
      pass: Object.values(checks).every(Boolean),
      checks,
      expected: c.expect,
      got: { status: r.verdict.status, diffMinor: r.verdict.diffMinor, codes },
      numbersCheckedInExplanation: finalGuard.checkedCount,
      foreignNumbersInFinalExplanation: finalGuard.foreignNumbers,
    });
  }

  // The "fixed because eval/trace showed it" case: a rogue explainer invents
  // a figure; the guard must block it and the pipeline must regenerate.
  const rogueLedger = dataset.find((c) => c.name === 'kitchen-sink').ledger;
  const rogueVerdict = auditLedger(rogueLedger);
  const rogueText = explainRogue(rogueVerdict);
  const rogueGuard = guardExplanation(rogueText, rogueVerdict);
  const rogueRun = await runAudit(rogueLedger, { explainerMode: 'rogue', writeTrace: false });
  const rogueCase = {
    description: 'Rogue explainer invents 987654321 minor units; guard blocks, template regenerates',
    before: { guardOk: rogueGuard.ok, foreignNumbers: rogueGuard.foreignNumbers },
    after: {
      hallucination_blocked: rogueRun.guard.hallucination_blocked,
      regenerated: rogueRun.regenerated,
      finalGuardOk: rogueRun.guard.finalOk,
      inventedNumberInFinalText: rogueRun.explanation.includes('987654321'),
    },
    pass: rogueGuard.ok === false
      && rogueRun.guard.hallucination_blocked === true
      && rogueRun.regenerated === true
      && rogueRun.guard.finalOk === true
      && !rogueRun.explanation.includes('987654321'),
  };

  const passed = cases.filter((c) => c.pass).length;
  const summary = {
    generated_at: new Date().toISOString(),
    dataset_cases: cases.length,
    passed,
    pass_rate: cases.length ? passed / cases.length : 0,
    numbers_checked_in_final_explanations: totalClaimed,
    foreign_numbers_in_final_explanations: totalForeignFinal,
    numeric_hallucination_rate: totalClaimed ? totalForeignFinal / totalClaimed : 0,
    rogue_explainer_case: rogueCase,
    future_agi_mode: rogueRun.futureAgi.mode,
    cases,
  };
  fs.writeFileSync(path.join(__dirname, 'eval-results.json'), JSON.stringify(summary, null, 2));
  console.log(
    `eval: ${passed}/${cases.length} cases passed | numbers checked ${totalClaimed} | ` +
    `foreign numbers in final explanations ${totalForeignFinal} | ` +
    `numeric hallucination rate ${summary.numeric_hallucination_rate} | ` +
    `rogue explainer blocked+regenerated: ${rogueCase.pass} | future_agi_mode=${summary.future_agi_mode}`
  );
  if (passed !== cases.length || !rogueCase.pass || totalForeignFinal !== 0) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
