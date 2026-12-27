// Free, offline tests: node --test tests/*.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const metrics = vm.runInNewContext(`${fs.readFileSync(path.join(root, 'metrics.js'), 'utf8')}
  ({ percentile, latencyStats, operationalMetrics, reviewMetrics, compareWithPrevious, latestComplete, targetStatus, projectCost, buildReport })`);
const plain = (value) => JSON.parse(JSON.stringify(value));

const scoring = require('../lib/scoring.js');
const { costOf } = require('../lib/pricing.js');
const { fingerprint, mapCases } = require('../lib/eval-run.js');
const { maskingCounts, redact } = require('../api/extract.js');
const evalHandler = require('../api/eval.js');
const matchingHandler = require('../api/reconcile-eval.js');
const { addResult } = require('../scripts/publish-benchmark.js');

const want = (extra = {}) => ({ text: 'Send the budget report', owner: 'Priya', due_date: '2027-01-15', ...extra });
const got = (extra = {}) => ({ priority: 'medium', confidence: 90, source_quote: 'I will send the budget report.', ...want(), ...extra });
const NOTES = 'Priya: I will send the  budget report.';
const scoreOne = (expected, predicted) => scoring.scoreCase({ id: 'x', notes: NOTES, expected }, predicted, NOTES);
const summary = (...cases) => scoring.summariseCases(cases);

test('precision, recall and F1, including nothing to divide by', () => {
  const { precision, recall, f1 } = scoring.prf(8, 1, 2);
  assert.deepEqual([precision, recall, f1].map((n) => (n * 100).toFixed(2)), ['80.00', '88.89', '84.21']);
  assert.deepEqual(scoring.prf(0, 0, 0), { precision: null, recall: null, f1: null });
  assert.deepEqual(scoring.prf(0, 2, 0), { precision: null, recall: 0, f1: 0 });
});

test('false positives and false negatives', () => {
  const result = summary(scoreOne([want()], [got(), got({ text: 'Paint the fence' })]), scoreOne([want()], []));
  assert.deepEqual([result.matched, result.extra, result.missed], [1, 1, 1]);
  assert.equal(scoreOne([want()], [got(), got()]).extra.length, 1);
});

test('a wrong owner counts in owner accuracy instead of dropping out', () => {
  const result = summary(scoreOne([want()], [got({ owner: 'Omar' })]), scoreOne([want()], [got()]));
  assert.deepEqual(result.fields.owner, { right: 1, total: 2 });
  assert.deepEqual([result.matched, result.missed, result.extra], [1, 1, 1]);
  assert.deepEqual([result.errors.owner, result.errors.missed, result.errors.unexpected], [1, 0, 0]);
});

test('dates, priority and missing details use only labelled cases', () => {
  const { fields } = summary(
    scoreOne([want({ date_type: 'explicit' })], [got({ due_date: '2027-01-16' })]),
    scoreOne([want({ date_type: 'relative', priority: 'high' })], [got({ priority: 'high' })]),
    scoreOne([want({ owner: null, due_date: null })], [got({ owner: null, due_date: '2027-01-15' })]),
  );
  assert.deepEqual(fields.due_date, { right: 1, total: 2 });
  assert.deepEqual([fields.due_date_explicit, fields.due_date_relative], [{ right: 0, total: 1 }, { right: 1, total: 1 }]);
  assert.deepEqual(fields.priority, { right: 1, total: 1 });
  assert.deepEqual([fields.missing_owner, fields.missing_due_date], [{ right: 1, total: 1 }, { right: 0, total: 1 }]);
});

test('quotes must be word for word, apart from spacing and quote marks', () => {
  assert.ok(scoring.isGrounded('I will send the budget   report.', NOTES));
  assert.ok(scoring.isGrounded('it’s done', "Al: it's done"));
  assert.ok(!scoring.isGrounded('I will send the report on the budget.', NOTES));
  assert.ok(!scoring.isGrounded('', NOTES));
  assert.deepEqual(summary(scoreOne([want()], [got({ source_quote: 'made up' })])).fields.source_quote, { right: 0, total: 1 });
});

test('case status', () => {
  assert.equal(scoreOne([want()], [got()]).status, 'passed');
  assert.equal(scoreOne([want()], [got({ due_date: null })]).status, 'partial');
  assert.equal(scoreOne([want()], []).status, 'failed');
  assert.equal(scoreOne([], [got()]).status, 'failed');
  assert.equal(scoreOne([], []).status, 'passed');
});

test('token cost, cached tokens and unknown models', () => {
  assert.equal(costOf('claude-sonnet-5-6', { input_tokens: 1e6, output_tokens: 1e6 }), 12);
  assert.equal(costOf('claude-sonnet-5-6', { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 1e6, cache_creation_input_tokens: 1e6 }), 2.6);
  assert.equal(costOf('some-new-model', { input_tokens: 1, output_tokens: 1 }), null);
  assert.equal(costOf('claude-sonnet-5-6', {}), null);
});

const run = (extra = {}) => ({
  v: 2, id: Math.random().toString(36), correlation_id: 'w1', attempt: 1, meeting_id: 'm1', type: 'extraction', status: 'success', model: 'm',
  input_tokens: 1000, output_tokens: 100, cost_usd: 0.01, latency_ms: 2000, total_ms: 5000, commitments: 4,
  masked: { emails: 0, phones: 0, cards: 0 }, created_at: '2027-01-01T00:00:00Z', ...extra,
});

test('costs: comparison included, evaluations separate, retries and unknown costs visible', () => {
  const ops = metrics.operationalMetrics([
    run({ status: 'error', error_code: 'timeout', cost_usd: null, meeting_id: null, total_ms: undefined }),
    run({ attempt: 2 }), run({ type: 'reconciliation', cost_usd: 0.02 }),
    run({ correlation_id: 'w2', cost_usd: 0.03 }),
  ], [{ cost_usd: 0.5, cases_total: 15 }]);
  const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} is not ${b}`);
  close(ops.runtime_cost, 0.06);
  close(ops.cost_per_meeting, 0.03);
  close(ops.cost_per_commitment, 0.0075);
  close(ops.retry_cost, 0.01);
  close(ops.evaluation_cost, 0.5);
  assert.equal(ops.unknown_cost_runs, 1);
  assert.equal(ops.requests, 19);
});

test('failures count, and a retried meeting still succeeds', () => {
  const { reliability } = metrics.operationalMetrics([
    run({ status: 'error', error_code: 'timeout' }), run({ attempt: 2 }),
    run({ correlation_id: 'w2', status: 'error', error_code: 'network' }),
    run({ type: 'reconciliation', status: 'error', error_code: 'timeout', fallback: true }),
  ], []);
  assert.deepEqual([reliability.requests, reliability.failed, reliability.request_rate], [4, 3, 0.25]);
  assert.deepEqual([reliability.meetings, reliability.meeting_rate], [2, 0.5]);
  assert.deepEqual([reliability.timeouts, reliability.retries, reliability.fallbacks], [2, 1, 1]);
});

test('percentiles: nearest rank, and hidden when there are too few runs', () => {
  assert.equal(metrics.percentile([5, 1, 3, 2, 4], 50), 3);
  assert.equal(metrics.percentile([1, 2, 3, 4], 50), 2);
  assert.equal(metrics.percentile(Array.from({ length: 100 }, (_, i) => i + 1), 95), 95);
  assert.equal(metrics.percentile([], 50), null);
  assert.deepEqual([metrics.latencyStats([1, 2]).p95, metrics.latencyStats([]).average], [null, null]);
  assert.equal(metrics.latencyStats(Array(20).fill(7)).p95, 7);
  assert.equal(metrics.latencyStats(Array(99).fill(7)).p99, null);
});

test('older and damaged records work, without inventing failures or masking', () => {
  const old = { id: 'o', meeting_id: 'm', model: 'm', input_tokens: 10, output_tokens: 5, cost_usd: 0.01, latency_ms: 900, created_at: '2026-12-26T00:00:00Z' };
  const ops = metrics.operationalMetrics([old, null, { ...old, id: 'p', type: 'reconciliation', fallback: true, cost_usd: null }], []);
  assert.deepEqual([ops.meetings, ops.reliability.requests, ops.privacy.runs, ops.privacy.older_runs], [1, 0, 0, 1]);
  assert.equal(ops.meeting_latency.average, null);
  assert.equal(ops.extraction_latency.average, 900);
  const empty = metrics.operationalMetrics([], []);
  assert.deepEqual([empty.cost_per_meeting, empty.reliability.request_rate], [null, null]);
  assert.ok(!JSON.stringify(empty).includes('NaN'));
});

test('masking counts, without the values', () => {
  const notes = 'bob@example.com, al@example.com, 555-013-4477, 4111 1111 1111 1111, already [EMAIL]';
  const counts = maskingCounts(notes, redact(notes));
  assert.deepEqual(counts, { emails: 2, phones: 1, cards: 1 });
  const { privacy } = metrics.operationalMetrics([run({ masked: counts }), run({ correlation_id: 'w2' })], []);
  assert.deepEqual([privacy.total, privacy.meetings_with_matches, privacy.runs], [4, 1, 2]);
});

const reviewed = (id, extra = {}) => ({ id, state: 'confirmed', edited: false, edits: {}, issues: [], needed_review: false, confidence: 95, ...extra });

test('human review rates count each commitment once', () => {
  const people = plain(metrics.reviewMetrics([
    reviewed('a', { state: 'pending' }), reviewed('a', { edited: true, edits: { owner: 'added', text: 'corrected' }, issues: ['missing_owner'], confidence: 55 }),
    reviewed('b'), reviewed('c', { state: 'dismissed' }), reviewed('d', { state: 'pending', confidence: 75 }), reviewed('e', { state: 'linked' }),
  ], []));
  assert.deepEqual([people.total, people.confirmed, people.edited, people.correction_rate, people.completion_rate], [5, 2, 1, 0.5, 0.8]);
  assert.deepEqual(people.fields[0], { field: 'owner', added: 1, corrected: 0 });
  assert.deepEqual(people.bands.map((band) => band.total), [3, 1, 1, 0]);
  assert.equal(people.bands[2].correction_rate, 1);
  assert.deepEqual([metrics.reviewMetrics([], []).correction_rate, metrics.reviewMetrics([], []).completion_rate], [null, null]);
});

test('older reviews use the ledger\'s own audit fields, or stay unknown', () => {
  const people = metrics.reviewMetrics([{ id: 'a', state: 'confirmed', edited: true }, { id: 'b', state: 'pending' }], [{ id: 'a', original_confidence: 60, validation_issues: ['low_confidence'] }]);
  assert.deepEqual(plain(people.bands.map((band) => band.total)), [0, 0, 1, 1]);
  assert.deepEqual([people.low_confidence, people.fields_known_for], [1, 0]);
});

const evaluation = (day, extra = {}) => ({ dataset: 'baseline', dataset_version: 'd1', scoring_version: '2', prompt_version: 'p1', model: 'm', status: 'complete', started_at: `2027-01-0${day}T00:00:00Z`, precision: 1, recall: 0.9, f1: 0.95, ...extra });

test('only like-for-like evaluations are compared, and partial ones never replace a complete one', () => {
  const now = evaluation(5, { f1: 0.97, prompt_version: 'p2' });
  const result = metrics.compareWithPrevious(now, [evaluation(1, { f1: 0.9 }), evaluation(2), evaluation(3, { dataset_version: 'd2' }), evaluation(4, { status: 'partial' }), evaluation(4, { dataset: 'challenge' }), now]);
  assert.equal(result.previous.started_at, evaluation(2).started_at);
  assert.equal(result.f1.toFixed(2), '0.02');
  assert.deepEqual([result.prompt_changed, result.model_changed], [true, false]);
  assert.equal(metrics.compareWithPrevious(now, [now, evaluation(1, { scoring_version: '1' })]), null);
  assert.equal(metrics.latestComplete('baseline', [evaluation(1), evaluation(4, { status: 'partial' })]).started_at, evaluation(1).started_at);
});

test('targets and cost projection', () => {
  assert.deepEqual([metrics.targetStatus('f1', 0.9, 15), metrics.targetStatus('f1', 0.89, 15), metrics.targetStatus('f1', null, 15), metrics.targetStatus('f1', 1, 3)],
    ['Meets target', 'Below target', 'Not measured', 'Insufficient data']);
  assert.deepEqual(plain(metrics.projectCost(0.02, 1000)), { monthly: 20, yearly: 240 });
  assert.equal(metrics.projectCost(null, 1000), null);
  assert.equal(metrics.projectCost(0.02, NaN), null);
});

test('the report holds totals only', () => {
  const secret = 'SECRET';
  const report = JSON.stringify(metrics.buildReport({
    runs: [run({ meeting_id: secret, correlation_id: secret, title: secret })],
    evals: [evaluation(1, { cases: [{ notes: secret }], id: secret })],
    published: [evaluation(2, { cases: [{ notes: secret }] })],
    reviews: [reviewed(secret, { text: secret })],
    commitments: [{ id: 'x', text: secret, owner: secret, source_quote: secret }],
    now: '2027-01-06T00:00:00Z',
  }));
  assert.ok(!report.includes(secret));
  assert.ok(report.includes('"f1":0.95') && report.includes('correction_rate'));
});

function call(handler, body, method = 'POST') {
  return new Promise((resolve) => {
    const res = { setHeader() {}, status(code) { this.code = code; return this; }, json(data) { resolve({ code: this.code, data }); } };
    handler({ method, body }, res);
  });
}

test('evals: switched off, unknown dataset, double submission, and partial runs', async (t) => {
  const { fetch } = globalThis;
  const saved = { key: process.env.ANTHROPIC_API_KEY, on: process.env.EVAL_ENABLED };
  t.after(() => {
    globalThis.fetch = fetch;
    for (const [name, value] of [['ANTHROPIC_API_KEY', saved.key], ['EVAL_ENABLED', saved.on]]) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  t.mock.method(console, 'error', () => {});
  process.env.ANTHROPIC_API_KEY = 'test';
  let requests = 0;
  globalThis.fetch = async () => {
    requests += 1;
    if (requests === 1) throw new Error('offline');
    return { ok: true, json: async () => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: '{"commitments":[]}' }], usage: { input_tokens: 10, output_tokens: 5 } }) };
  };

  process.env.EVAL_ENABLED = 'false';
  for (const handler of [evalHandler, matchingHandler]) assert.deepEqual((await call(handler, {})).data.code, 'evaluation_disabled');
  assert.equal(requests, 0);

  process.env.EVAL_ENABLED = 'true';
  assert.equal((await call(evalHandler, { dataset: 'toString' })).code, 400);
  assert.equal((await call(evalHandler, { dataset: '../secret' })).code, 400);
  const [first, second] = await Promise.all([call(evalHandler, { dataset: 'baseline' }), call(evalHandler, { dataset: 'baseline' })]);
  assert.deepEqual([second.code, second.data.code], [409, 'already_running']);
  assert.equal(requests, 15);
  assert.deepEqual([first.data.status, first.data.cases_failed, first.data.cases_total], ['partial', 1, 15]);
  assert.equal(first.data.errors.processing, 1);
  assert.equal(first.data.cases.filter((item) => item.status === 'error').length, 1);
  assert.throws(() => addResult(null, first.data), /nothing was published/);

  globalThis.fetch = async () => { throw new Error('offline'); };
  assert.deepEqual((await call(evalHandler, {})).data.code, 'network');
});

test('publishing replaces only the same dataset, and case counts are capped', async () => {
  const published = addResult({ results: [evaluation(1), evaluation(1, { dataset: 'challenge' })] }, evaluation(2));
  assert.deepEqual(published.results.map((item) => item.dataset), ['challenge', 'baseline']);
  await assert.rejects(mapCases(Array(41).fill({}), async () => {}), /limited to/);
  assert.notEqual(fingerprint([1]), fingerprint([2]));
});

test('challenge cases are labelled and valid', () => {
  const cases = require('../eval/challenge-cases.json');
  assert.equal(cases.length, 25);
  assert.equal(cases.filter((item) => item.holdout).length, 5);
  assert.equal(new Set(cases.map((item) => item.id)).size, 25);
  for (const { id, category, expected } of cases) {
    assert.ok(category, id);
    for (const item of expected) assert.equal(Boolean(item.due_date), Boolean(item.date_type), id);
    assert.equal(scoring.matchCommitments(expected, expected).matched.length, expected.length, id);
  }
});
