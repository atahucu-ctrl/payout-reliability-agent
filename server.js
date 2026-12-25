'use strict';
/** Zero-dependency demo server (node:http). PORT env, default 4173. */

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { runAudit } = require('./src/pipeline');
const { SAMPLES } = require('./src/samples');
const { futureAgiStatus } = require('./src/futureagi');

const PORT = Number(process.env.PORT || 4173);

function sendJson(res, code, obj) {
  const body = JSON.stringify(obj, null, 2);
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' });
  res.end(body);
}

function evalSummary() {
  try {
    const r = JSON.parse(fs.readFileSync(path.join(__dirname, 'eval', 'eval-results.json'), 'utf8'));
    return {
      dataset_cases: r.dataset_cases, passed: r.passed, pass_rate: r.pass_rate,
      numeric_hallucination_rate: r.numeric_hallucination_rate,
      numbers_checked: r.numbers_checked_in_final_explanations,
    };
  } catch {
    return null; // run `npm run eval` first
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (req.method === 'GET' && url.pathname === '/') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      return res.end(fs.readFileSync(path.join(__dirname, 'public', 'index.html')));
    }
    if (req.method === 'GET' && url.pathname === '/api/health') {
      return sendJson(res, 200, { ok: true, service: 'payout-reliability-agent', future_agi: futureAgiStatus(), eval: evalSummary() });
    }
    if (req.method === 'GET' && url.pathname === '/api/samples') {
      return sendJson(res, 200, SAMPLES);
    }
    if (req.method === 'POST' && url.pathname === '/api/audit') {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw || '{}');
      const ledger = body.ledger || body;
      const result = await runAudit(ledger, { explainerMode: body.explainerMode || 'template' });
      return sendJson(res, 200, {
        verdict: result.verdict,
        explanation: result.explanation,
        guard: result.guard,
        regenerated: result.regenerated,
        future_agi: result.futureAgi,
        trace_id: result.traceId,
        input_sha256: result.inputHash,
        eval: evalSummary(),
      });
    }
    return sendJson(res, 404, { error: 'not found' });
  } catch (e) {
    return sendJson(res, 400, { error: String(e.message || e) });
  }
});

if (require.main === module) {
  server.listen(PORT, () => console.log(`Payout Reliability Agent demo: http://localhost:${PORT}`));
}
module.exports = { server };
