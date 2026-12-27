// Every number on the AI Performance screen is worked out here, from saved records.
// Pure functions, no page code. Null means "not measured", which is never shown as 0.

const QUALITY_TARGETS = { precision: 0.9, recall: 0.9, f1: 0.9, due_date: 0.85 }; // our own goals, not an industry standard
const MIN_CASES_FOR_TARGET = 10;
const MIN_RUNS = { p95: 20, p99: 100 }; // below this a percentile is just the slowest run
const MAX_RUNS_KEPT = 500;
const MAX_EVALS_KEPT = 100;

const isNumber = Number.isFinite;
const sumOf = (list, pick) => list.reduce((total, item) => total + (pick(item) || 0), 0);
const rate = (part, whole) => (whole ? part / whole : null);
const average = (values) => (values.length ? sumOf(values, (value) => value) / values.length : null);

// Older runs have no type, status or timings. Fill in only what is certain.
function normalizeRuns(runs) {
  return runs.filter((run) => run && typeof run === 'object').map((run) => ({
    ...run,
    type: run.type || 'extraction',
    status: run.status || (run.fallback ? 'error' : 'success'),
    workflow: run.correlation_id || run.meeting_id || run.id,
    is_tracked: run.v >= 2, // saved since failures, masking and stage timings are recorded
  }));
}

// Nearest-rank percentile: the smallest value with at least p% of values at or below it
function percentile(values, p) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)];
}

function latencyStats(values) {
  const known = values.filter(isNumber);
  return {
    count: known.length,
    average: average(known),
    p50: percentile(known, 50),
    p95: known.length >= MIN_RUNS.p95 ? percentile(known, 95) : null,
    p99: known.length >= MIN_RUNS.p99 ? percentile(known, 99) : null,
    fastest: known.length ? Math.min(...known) : null,
    slowest: known.length ? Math.max(...known) : null,
  };
}

function operationalMetrics(allRuns, evals) {
  const runs = normalizeRuns(allRuns);
  const ofType = (type) => runs.filter((run) => run.type === type);
  const extractions = ofType('extraction').filter((run) => run.status === 'success');
  const comparisons = ofType('reconciliation');
  const tracked = runs.filter((run) => run.is_tracked);
  const workflows = Map.groupBy(tracked.filter((run) => run.type === 'extraction'), (run) => run.workflow);
  const succeeded = [...workflows.values()].filter((list) => list.some((run) => run.status === 'success')).length;
  const cost = (list) => sumOf(list, (run) => run.cost_usd);
  const withCount = extractions.filter((run) => isNumber(run.commitments));
  const countedMeetings = new Set(withCount.map((run) => run.workflow));
  const masked = tracked.filter((run) => run.type === 'extraction' && run.masked);
  const errors = Object.entries(Object.groupBy(tracked.filter((run) => run.status === 'error'), (run) => run.error_code || 'unknown'))
    .map(([code, list]) => [code, list.length]);
  const maskedCount = (key) => sumOf(masked, (run) => run.masked[key]);

  return {
    meetings: extractions.length,
    requests: runs.length + sumOf(evals, (run) => run.cases_total),
    input_tokens: sumOf(runs, (run) => run.input_tokens),
    output_tokens: sumOf(runs, (run) => run.output_tokens),
    runtime_cost: cost(runs),
    extraction_cost: cost(ofType('extraction')),
    comparison_cost: cost(comparisons),
    retry_cost: cost(runs.filter((run) => run.attempt > 1)),
    evaluation_cost: cost(evals),
    // Failed calls report no usage, so their cost is unknown, not zero
    unknown_cost_runs: runs.filter((run) => !isNumber(run.cost_usd)).length,
    cost_per_meeting: rate(cost(runs), extractions.length),
    cost_per_commitment: rate(cost(runs.filter((run) => countedMeetings.has(run.workflow))), sumOf(withCount, (run) => run.commitments)),
    meeting_latency: latencyStats(extractions.map((run) => run.total_ms)),
    extraction_latency: latencyStats(extractions.map((run) => run.latency_ms)),
    comparison_latency: latencyStats(comparisons.map((run) => run.latency_ms)),
    reliability: {
      requests: tracked.length,
      successful: tracked.filter((run) => run.status === 'success').length,
      failed: tracked.filter((run) => run.status === 'error').length,
      request_rate: rate(tracked.filter((run) => run.status === 'success').length, tracked.length),
      meetings: workflows.size,
      meeting_rate: rate(succeeded, workflows.size),
      timeouts: tracked.filter((run) => run.error_code === 'timeout').length,
      retries: tracked.filter((run) => run.attempt > 1 && run.type === 'extraction').length,
      fallbacks: comparisons.filter((run) => run.fallback).length,
      errors,
    },
    privacy: {
      runs: masked.length,
      older_runs: extractions.length - masked.length,
      emails: maskedCount('emails'),
      phones: maskedCount('phones'),
      cards: maskedCount('cards'),
      total: maskedCount('emails') + maskedCount('phones') + maskedCount('cards'),
      meetings_with_matches: masked.filter((run) => run.masked.emails + run.masked.phones + run.masked.cards > 0).length,
    },
  };
}

/* People reviewing the AI's work */

const CONFIDENCE_BANDS = [
  { key: 'high', label: 'High (90 to 100)', test: (value) => value >= 90 && value <= 100 },
  { key: 'medium', label: 'Medium (70 to 89)', test: (value) => value >= 70 && value < 90 },
  { key: 'low', label: 'Low (below 70)', test: (value) => value >= 0 && value < 70 },
  { key: 'unknown', label: 'Unknown', test: () => true },
];

// One record per extracted commitment. Older ones are completed from the ledger's own
// audit fields where possible, and otherwise left as unknown.
function reviewMetrics(records, commitments) {
  const ledger = new Map(commitments.filter(Boolean).map((item) => [item.id, item]));
  const items = [...new Map(records.filter(Boolean).map((record) => [record.id, record])).values()].map((record) => ({
    ...record,
    confidence: record.confidence ?? ledger.get(record.id)?.original_confidence ?? null,
    issues: record.issues ?? ledger.get(record.id)?.validation_issues ?? null,
  }));
  const summarize = (list) => {
    const inState = (...states) => list.filter((item) => states.includes(item.state)).length;
    const confirmed = inState('confirmed');
    const edited = list.filter((item) => item.state === 'confirmed' && item.edited).length;
    return {
      total: list.length, confirmed, edited, unedited: confirmed - edited,
      dismissed: inState('dismissed'), linked: inState('linked'), pending: inState('pending', 'held'),
      correction_rate: rate(edited, confirmed),
    };
  };
  const all = summarize(items);
  const withIssues = items.filter((item) => item.issues);
  const hasIssue = (issue) => withIssues.filter((item) => item.issues.includes(issue)).length;
  const editedItems = items.filter((item) => item.state === 'confirmed' && item.edited);
  const withFields = editedItems.filter((item) => item.edits);
  const edits = (field, kind) => withFields.filter((item) => item.edits[field] === kind).length;
  const band = (item) => CONFIDENCE_BANDS.find(({ key, test }) => key === 'unknown' || (isNumber(item.confidence) && test(item.confidence))).key;
  return {
    ...all,
    needed_review: items.filter((item) => item.needed_review).length,
    missing_owner: hasIssue('missing_owner'),
    missing_due_date: hasIssue('missing_due_date'),
    low_confidence: hasIssue('low_confidence'),
    issues_known_for: withIssues.length,
    completion_rate: rate(all.confirmed + all.dismissed + all.linked, all.total),
    fields: ['owner', 'due_date', 'priority', 'text'].map((field) => ({ field, added: edits(field, 'added'), corrected: edits(field, 'corrected') })),
    fields_known_for: withFields.length,
    bands: CONFIDENCE_BANDS.map(({ key, label }) => ({ key, label, ...summarize(items.filter((item) => band(item) === key)) })),
  };
}

/* Evaluations */

// Only runs on the same cases with the same scoring rules can be compared
const comparisonKey = (run) => [run.dataset, run.dataset_version, run.scoring_version].join('|');

function comparableRuns(run, runs) {
  return runs.filter((other) => other.status === 'complete' && comparisonKey(other) === comparisonKey(run))
    .sort((a, b) => a.started_at.localeCompare(b.started_at));
}

function compareWithPrevious(run, runs) {
  const previous = comparableRuns(run, runs).findLast((other) => other.started_at < run.started_at);
  if (!previous) return null;
  const change = (key) => (isNumber(run[key]) && isNumber(previous[key]) ? run[key] - previous[key] : null);
  return {
    previous,
    precision: change('precision'),
    recall: change('recall'),
    f1: change('f1'),
    model_changed: run.model !== previous.model,
    prompt_changed: run.prompt_version !== previous.prompt_version,
  };
}

const latestComplete = (dataset, runs) => runs
  .filter((run) => run.dataset === dataset && run.status === 'complete')
  .sort((a, b) => a.started_at.localeCompare(b.started_at)).at(-1) || null;

function targetStatus(key, value, cases) {
  if (!isNumber(value)) return 'Not measured';
  if (cases < MIN_CASES_FOR_TARGET) return 'Insufficient data';
  return value >= QUALITY_TARGETS[key] ? 'Meets target' : 'Below target';
}

const fieldRate = (field) => (field ? rate(field.right, field.total) : null);

function projectCost(costPerMeeting, meetings) {
  if (!isNumber(costPerMeeting) || !isNumber(meetings) || meetings < 0) return null;
  return { monthly: costPerMeeting * meetings, yearly: costPerMeeting * meetings * 12 };
}

/* Report. Built from totals only, so no notes, quotes, names or titles can get in. */

function evalForReport(run, source) {
  const keys = ['dataset', 'dataset_name', 'dataset_version', 'prompt_version', 'scoring_version', 'model', 'status', 'started_at',
    'duration_ms', 'cases_total', 'cases_failed', 'precision', 'recall', 'f1', 'matched', 'missed', 'extra', 'fields', 'errors',
    'holdout', 'selection_accuracy', 'relationship_accuracy', 'field_accuracy', 'usage', 'cost_usd', 'average_latency_ms'];
  return { source, ...Object.fromEntries(keys.filter((key) => key in run).map((key) => [key, run[key]])) };
}

function buildReport({ runs, evals, published, reviews, commitments, now }) {
  const models = [...new Set([...runs, ...evals].filter(Boolean).map((run) => run.model).filter(Boolean))];
  return {
    report: 'Handoff AI performance',
    schema_version: 1,
    generated_at: now,
    scope: 'Operational numbers cover this browser only. Costs are estimates.',
    models,
    quality_targets: QUALITY_TARGETS,
    evaluations: [
      ...published.map((run) => evalForReport(run, 'published benchmark')),
      ...evals.filter((run) => run.status !== 'error').map((run) => evalForReport(run, 'this browser')),
    ],
    operations: operationalMetrics(runs, evals),
    human_review: reviewMetrics(reviews, commitments),
  };
}
