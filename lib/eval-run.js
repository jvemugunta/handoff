// Shared by both evals: bounded concurrency, version details, and no double runs.
const { createHash } = require('node:crypto');
const { PRICING_CHECKED_ON } = require('./pricing.js');

const CONCURRENCY = 5;
const MAX_CASES = 40;

// Changes whenever the content does, so nobody has to remember to update a version number
const fingerprint = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 8);

async function mapCases(cases, run) {
  if (cases.length > MAX_CASES) throw new Error(`An eval is limited to ${MAX_CASES} cases.`);
  const results = new Array(cases.length);
  let next = 0;
  await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
    while (next < cases.length) {
      const index = next++;
      results[index] = await run(cases[index]);
    }
  }));
  return results;
}

// `calls` are the model results from the cases that ran
function describeRun({ dataset, name, cases, startedAt, promptVersion, scoringVersion, calls, failed }) {
  const sum = (pick) => calls.reduce((total, call) => total + pick(call), 0);
  return {
    dataset,
    dataset_name: name,
    dataset_version: fingerprint(cases),
    prompt_version: promptVersion,
    scoring_version: scoringVersion,
    model: calls[0]?.model || null,
    status: failed ? 'partial' : 'complete',
    started_at: new Date(startedAt).toISOString(),
    duration_ms: Date.now() - startedAt,
    cases_total: cases.length,
    cases_failed: failed,
    usage: { input_tokens: sum((call) => call.usage.input_tokens), output_tokens: sum((call) => call.usage.output_tokens) },
    cost_usd: calls.every((call) => call.cost_usd !== null) ? sum((call) => call.cost_usd) : null,
    pricing_checked_on: PRICING_CHECKED_ON,
    average_latency_ms: calls.length ? Math.round(sum((call) => call.latency_ms) / calls.length) : null,
  };
}

// Stops a double click or a second tab from paying twice. It only covers one server
// instance, so it is not a rate limit. EVAL_ENABLED is the real control.
const running = new Set();

async function handleEval(req, res, name, run) {
  if (process.env.EVAL_ENABLED !== 'true') {
    return res.status(403).json({ error: 'The eval is switched off on this site.', code: 'evaluation_disabled' });
  }
  if (running.has(name)) return res.status(409).json({ error: 'This eval is already running. Wait for it to finish.', code: 'already_running' });
  running.add(name);
  try {
    const { summary, error } = await run();
    if (summary) return res.status(200).json(summary);
    console.error('Every eval case failed:', error);
    return res.status(error.status || 500).json({
      error: error.status ? error.message : 'Something went wrong. Please try again.',
      code: error.code || 'unknown',
    });
  } finally {
    running.delete(name);
  }
}

module.exports = { fingerprint, mapCases, describeRun, handleEval };
