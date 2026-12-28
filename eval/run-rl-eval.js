'use strict';
/** RL environment discrimination eval: good/heuristic must pass,
 *  idle/cheat/sloppy must fail, across easy/medium/hard seeded episodes. */
const fs = require('node:fs');
const path = require('node:path');
const { evaluateAgent } = require('../src/rl-env');

const SEEDS = Number(process.argv[2] || 50);
const rows = [];
for (const agent of ['good', 'heuristic', 'idle', 'cheat', 'sloppy']) {
  rows.push(...evaluateAgent(agent, SEEDS));
}
for (const r of rows) {
  console.log(
    `${r.agent.padEnd(10)} ${r.difficulty.padEnd(7)} passes ${r.passes}/${r.episodes}` +
    `  passRate ${r.passRate}  meanScore ${r.meanScore}`
  );
}
const out = {
  generatedAt: new Date().toISOString(),
  seedsPerDifficulty: SEEDS,
  passBar: 0.8,
  rows,
};
fs.writeFileSync(path.join(__dirname, 'rl-eval-results.json'), JSON.stringify(out, null, 2));
console.log('wrote eval/rl-eval-results.json');
