// The AI Performance screen. The numbers come from metrics.js.
//
// Two kinds are kept apart: evaluations score the AI against known answers, and
// operational numbers describe what happened in this browser.

const DATASETS = {
  baseline: { label: 'Baseline', about: '15 short, clean meetings. The original test set.', url: '/api/eval' },
  challenge: { label: 'Challenge', about: '25 harder meetings: changed minds, missing names, noise and trick instructions.', url: '/api/eval' },
  matching: { label: 'Cross-meeting', about: '18 cases that check whether updates are matched to the right existing commitment.', url: '/api/reconcile-eval' },
};
const ERROR_NAMES = {
  network: 'Network error', timeout: 'Timeout', rate_limited: 'Rate limited', provider_unavailable: 'Provider unavailable',
  invalid_response: 'Invalid model response', validation_error: 'Validation error', extraction_disabled: 'Extraction switched off',
  evaluation_disabled: 'Evaluation switched off', already_running: 'Already running', not_configured: 'Server not set up', unknown: 'Other error',
};
const OPERATIONS = { extraction: 'Extraction', reconciliation: 'Cross-meeting comparison', evaluation: 'Evaluation' };
const HISTORY_PAGE = 50;

const perf = {
  view: 'overview',
  dataset: 'baseline',
  source: null, // 'local' or 'published', or null for the newest
  attentionOnly: false,
  canRun: false,
  running: false,
  message: '',
  error: '',
  published: [], // from eval/benchmark-results.json
  caseDetails: new Map(), // started_at to cases, for runs since the page was opened
  meetingsPerMonth: 1000,
  history: { search: '', operation: 'all', model: 'all', status: 'all', from: '', to: '', shown: HISTORY_PAGE },
};

const DASH = '—';
const percentOr = (value, empty = DASH) => (Number.isFinite(value) ? `${(value * 100).toFixed(1).replace(/\.0$/, '')}%` : empty);
const secondsOr = (ms, empty = DASH) => (Number.isFinite(ms) ? `${(ms / 1000).toFixed(1)} s` : empty);
const costOr = (usd) => (Number.isFinite(usd) ? formatCost(usd) : DASH);
const dollars = (usd) => usd.toLocaleString('en-US', { style: 'currency', currency: 'USD' });
const number = (value) => (Number.isFinite(value) ? value.toLocaleString() : DASH);
const when = (timestamp) => new Date(timestamp).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const evalRuns = () => store.read('evals').filter((run) => run && run.started_at);
const scoredRuns = () => evalRuns().filter((run) => run.status !== 'error');
const meetingsById = () => new Map(store.read('meetings').filter(Boolean).map((meeting) => [meeting.id, meeting.title]));
const text = (content, className = 'hint') => el('p', { className, textContent: content });

/* Building blocks */

function section(title, digest, content, open = false) {
  return el('details', { className: 'panel fold', open },
    el('summary', {}, el('h2', { textContent: title }), el('span', { className: 'digest', textContent: digest })),
    el('div', { className: 'fold-body' }, ...content));
}

// A labelled bar. The value is always written next to it, so the bar itself is decoration.
function meter(label, value, { detail = '', target, note, tone = '' } = {}) {
  const track = el('span', { className: 'meter-track' });
  track.setAttribute('aria-hidden', 'true');
  if (Number.isFinite(value)) {
    const fill = el('span', { className: `meter-fill ${tone}` });
    fill.style.width = `${Math.min(100, value * 100)}%`;
    track.append(fill);
  }
  if (target) {
    const mark = el('span', { className: 'meter-target' });
    mark.style.left = `${target * 100}%`;
    track.append(mark);
  }
  return el('div', { className: 'meter' },
    el('p', { className: 'meter-label' }, el('span', { textContent: label }), el('strong', { textContent: detail || percentOr(value, 'Not measured') })),
    track,
    ...(note ? [text(note)] : []));
}

function svg(tag, attributes, ...children) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  node.append(...children);
  return node;
}

// Points are { value, label }. The scale always starts at zero.
function lineChart(points, { max, format, name }) {
  const [width, height, left, bottom] = [600, 140, 46, 20];
  const x = (i) => left + (points.length === 1 ? (width - left) / 2 : (i * (width - left - 12)) / (points.length - 1) + 4);
  const y = (value) => 10 + (1 - value / max) * (height - bottom - 10);
  const chart = svg('svg', { viewBox: `0 0 ${width} ${height}`, class: 'chart', role: 'img', 'aria-label': `${name}: ${points.map((point) => `${point.label}, ${format(point.value)}`).join('; ')}` });
  for (const value of [0, max / 2, max]) {
    const label = svg('text', { x: left - 8, y: y(value) + 4, 'text-anchor': 'end' });
    label.textContent = format(value);
    chart.append(svg('line', { x1: left, x2: width, y1: y(value), y2: y(value) }), label);
  }
  if (points.length > 1) chart.append(svg('polyline', { points: points.map((point, i) => `${x(i)},${y(point.value)}`).join(' ') }));
  points.forEach((point, i) => {
    const title = svg('title', {});
    title.textContent = `${point.label}: ${format(point.value)}`;
    chart.append(svg('circle', { cx: x(i), cy: y(point.value), r: 4 }, title));
  });
  return chart;
}

// A table on wide screens and stacked cards on phones. Each row can open to show details.
function dataTable(name, columns, rows) {
  const table = el('table', { className: 'data-table' });
  table.setAttribute('role', 'table');
  table.setAttribute('aria-label', name);
  const role = (node, value) => {
    node.setAttribute('role', value);
    return node;
  };
  table.append(role(el('thead', {}, role(el('tr', {}, ...[...columns, 'Details'].map((label) => role(el('th', { scope: 'col', textContent: label }), 'columnheader'))), 'row')), 'rowgroup'));
  for (const { cells, details, label } of rows) {
    const body = role(el('tbody', {}), 'rowgroup');
    const toggle = el('button', { type: 'button', className: 'text-button', textContent: 'Show' });
    toggle.setAttribute('aria-expanded', 'false');
    toggle.setAttribute('aria-label', `Show details for ${label}`);
    toggle.addEventListener('click', () => {
      const open = toggle.getAttribute('aria-expanded') === 'false';
      toggle.setAttribute('aria-expanded', String(open));
      toggle.textContent = open ? 'Hide' : 'Show';
      toggle.setAttribute('aria-label', `${open ? 'Hide' : 'Show'} details for ${label}`);
      if (!open) body.lastElementChild.remove();
      else body.append(role(el('tr', { className: 'detail-row' }, role(el('td', { colSpan: columns.length + 1 }, ...details()), 'cell')), 'row'));
    });
    body.append(role(el('tr', {}, ...[...cells, toggle].map((cell, i) => {
      const td = role(el('td', {}, cell), 'cell');
      td.dataset.label = columns[i] || '';
      return td;
    })), 'row'));
    table.append(body);
  }
  return table;
}

/* Overview */

const latestLocal = (dataset) => latestComplete(dataset, scoredRuns());
const latestPublished = (dataset) => perf.published.find((run) => run.dataset === dataset) || null;

// The newest complete result, wherever it came from
function newestResult(dataset) {
  const local = latestLocal(dataset);
  const published = latestPublished(dataset);
  if (!local || !published) return local ? { run: local, source: 'local' } : published ? { run: published, source: 'published' } : null;
  return local.started_at > published.started_at ? { run: local, source: 'local' } : { run: published, source: 'published' };
}
const sourceName = (source) => (source === 'local' ? 'Your run in this browser' : 'Published benchmark');

function headlineCard(iconId, label, value, subtitle, detail) {
  return el('div', { className: 'panel headline' },
    el('span', { className: 'icon-tile' }, icon(iconId)),
    el('h2', { textContent: label }),
    el('p', { className: `headline-value ${value.length > 8 ? 'long' : ''}`, textContent: value }),
    text(subtitle, 'status'),
    text(detail));
}

function headlineCards(ops, people) {
  const baseline = newestResult('baseline');
  const challenge = newestResult('challenge');
  const evalDetail = [
    baseline && `${baseline.run.cases_total} baseline meetings, ${shortDate(localDay(baseline.run.started_at))}. ${sourceName(baseline.source)}.`,
    challenge && `Harder set of ${challenge.run.cases_total}: ${percentOr(challenge.run.f1)}.`,
  ].filter(Boolean).join(' ');
  const { meeting_latency: latency } = ops;
  return el('div', { className: 'headlines' },
    headlineCard('icon-target', 'Extraction F1', baseline ? percentOr(baseline.run.f1) : 'Not evaluated', 'Commitment detection quality', evalDetail || 'No evaluation has been run yet.'),
    headlineCard('icon-clock', 'Average latency', secondsOr(latency.average), 'Average processing time',
      latency.count ? `${plural(latency.count, 'meeting')} measured from click to result.` : 'Measured from your next meeting on.'),
    headlineCard('icon-coin', 'Average cost', costOr(ops.cost_per_meeting), 'Estimated cost per meeting',
      ops.meetings ? `${plural(ops.meetings, 'meeting')}, including comparisons.` : 'No meetings processed yet.'),
    headlineCard('icon-person', 'Human correction rate', percentOr(people.correction_rate), 'Confirmed items edited by people',
      people.confirmed ? `${people.edited} of ${people.confirmed}. Filling in a detail the notes left out counts too, so this is not an error rate.` : 'Nothing confirmed yet.'));
}

function publishedPanel() {
  const rows = perf.published;
  const heading = el('h2', { textContent: 'Published benchmark' });
  if (!rows.length) return el('section', { className: 'panel' }, heading, text('No benchmark results have been published yet.', 'status'));
  const open = (dataset) => {
    Object.assign(perf, { dataset, source: 'published' });
    showView('evaluations');
  };
  return el('section', { className: 'panel published' }, heading,
    text('Real evaluation runs saved with the app, so you can check the quality without paying for a run. They test the AI against known answers.', 'status'),
    el('ul', {}, ...rows.map((run) => el('li', {},
      el('div', {},
        el('h3', { textContent: `${run.dataset_name} (${run.cases_total} cases)` }),
        text(`${shortDate(localDay(run.started_at))}, ${run.model}, cost ${costOr(run.cost_usd)}`)),
      factList('scores', [['Precision', percentOr(run.precision)], ['Recall', percentOr(run.recall)], ['F1', percentOr(run.f1)]]),
      actionButton('See cases', () => open(run.dataset), 'small')))));
}

function reviewSection(people) {
  if (!people.total) return section('Human review', 'Nothing reviewed yet', [text('Extract a meeting to see how much of the AI\'s work people confirm, correct or dismiss.', 'status')]);
  const names = { owner: 'Owner', due_date: 'Due date', priority: 'Priority', text: 'Description' };
  return section('Human review', `${people.confirmed} confirmed, ${people.edited} edited, ${people.dismissed} dismissed`, [
    factList('tiles', [
      ['Commitments extracted', people.total],
      ['Required human review', people.needed_review],
      ['Confirmed without edits', people.unedited],
      ['Confirmed after edits', people.edited],
      ['Dismissed', people.dismissed],
      ['Linked to an existing item', people.linked],
      ['Awaiting a decision', people.pending],
      ['Review completion', percentOr(people.completion_rate)],
    ]),
    el('h3', { textContent: 'Why items needed review' }),
    factList('facts', [['Missing owner', people.missing_owner], ['Missing due date', people.missing_due_date], ['Low confidence', people.low_confidence]]),
    el('h3', { textContent: 'What people changed' }),
    people.fields_known_for
      ? el('table', { className: 'mini-table' },
        el('thead', {}, el('tr', {}, ...['Field', 'Filled in a blank', 'Changed the AI\'s value'].map((label) => el('th', { scope: 'col', textContent: label })))),
        el('tbody', {}, ...people.fields.map(({ field, added, corrected }) => el('tr', {},
          el('th', { scope: 'row', textContent: names[field] }), el('td', { textContent: added }), el('td', { textContent: corrected })))))
      : text(people.edited ? 'Field details are recorded from this version on.' : 'No confirmed item has been edited.', 'status'),
    ...(people.fields_known_for && people.fields_known_for < people.edited ? [text(`Known for ${people.fields_known_for} of ${people.edited} edited items. Older ones did not record it.`)] : []),
    text('Correction rate is edited items divided by confirmed items. Review completion counts confirmed, dismissed and linked items. A dismissed item is not always an AI mistake, and none of these numbers measure accuracy.'),
  ], true);
}

function confidenceSection(people) {
  const largest = Math.max(...people.bands.map((band) => band.total), 1);
  const tones = { high: '', medium: 'soft', low: 'warning', unknown: 'neutral' };
  return section('Confidence and human oversight', people.total ? people.bands.filter((band) => band.total).map((band) => `${band.total} ${band.key}`).join(', ') : 'No data yet', [
    text('AI confidence is a model-generated estimate. These results show how people reviewed and corrected the model\'s suggestions.', 'status'),
    ...people.bands.map((band) => meter(band.label, band.total / largest, {
      detail: plural(band.total, 'item'),
      tone: tones[band.key],
      note: band.total ? `${band.confirmed} confirmed (${band.edited} edited), ${band.dismissed} dismissed, ${band.linked} linked, ${band.pending} pending. Correction rate ${percentOr(band.correction_rate, 'not measured')}.` : '',
    })),
    text(`Anything below ${CONFIDENCE_THRESHOLD}% must be checked by a person before it can be confirmed. These numbers are not proof that the confidence is accurate.`),
  ]);
}

function crossMeetingSection(ops) {
  const runs = normalizeRuns(store.read('runs')).filter((run) => run.type === 'reconciliation');
  const matches = store.read('matches').filter(Boolean);
  const inState = (...states) => matches.filter((match) => states.includes(match.state)).length;
  const kind = (...kinds) => matches.filter((match) => kinds.includes(match.relationship)).length;
  const quality = newestResult('matching');
  return section('Cross-meeting intelligence', matches.length ? `${plural(matches.length, 'suggestion')}, ${inState('approved')} approved` : 'No suggestions yet', [
    ...(runs.length ? [factList('tiles', [
      ['AI comparisons', runs.filter((run) => !run.fallback).length],
      ['Candidates checked', sumOf(runs, (run) => run.candidates)],
      ['Duplicates suggested', kind('POSSIBLE_DUPLICATE')],
      ['Deadline changes', kind('DEADLINE_CHANGED')],
      ['Ownership changes', kind('OWNER_CHANGED')],
      ['Completions', kind('COMPLETION_REPORTED')],
      ['Blockers', kind('BLOCKER_REPORTED')],
      ['Several changes or unclear', kind('MULTIPLE_CHANGES', 'UNCERTAIN', 'PRIORITY_CHANGED')],
      ['Approved', inState('approved')],
      ['Rejected', inState('rejected', 'separate')],
      ['Unresolved', inState('pending')],
      ['Wording-only fallbacks', ops.reliability.fallbacks],
    ])] : [text('This fills in when new notes mention something already in your ledger.', 'status')]),
    text('Approvals are people\'s decisions, not a measure of accuracy.'),
    ...(quality ? [text(`Measured quality: precision ${percentOr(quality.run.precision)}, recall ${percentOr(quality.run.recall)} on ${quality.run.cases_total} test cases (${sourceName(quality.source).toLowerCase()}).`, 'status')] : []),
  ]);
}

function costSection(ops) {
  const input = el('input', { type: 'number', id: 'meetings-per-month', min: 0, max: 1000000, value: perf.meetingsPerMonth });
  const output = el('div', { className: 'projection' });
  output.setAttribute('aria-live', 'polite');
  const project = () => {
    const estimate = projectCost(ops.cost_per_meeting, input.value === '' ? NaN : Number(input.value));
    output.replaceChildren(estimate
      ? factList('tiles', [['Projected monthly cost', dollars(estimate.monthly)], ['Projected yearly cost', dollars(estimate.yearly)], ['Based on', plural(ops.meetings, 'meeting')]])
      : text(ops.meetings ? 'Enter a number of meetings.' : 'Process a meeting first. The projection uses your measured average cost.', 'status'));
  };
  input.addEventListener('input', () => {
    perf.meetingsPerMonth = input.value;
    project();
  });
  project();
  return section('Cost and token usage', ops.meetings ? `${plural(ops.meetings, 'meeting')}, ${costOr(ops.runtime_cost)} in total` : 'No data yet', [
    factList('tiles', [
      ['Meetings processed', ops.meetings],
      ['Cost per meeting', costOr(ops.cost_per_meeting)],
      ['Cost per commitment', costOr(ops.cost_per_commitment)],
      ['Extraction', costOr(ops.extraction_cost)],
      ['Cross-meeting comparison', costOr(ops.comparison_cost)],
      ['Of that, retries', costOr(ops.retry_cost)],
      ['Total for meetings', costOr(ops.runtime_cost)],
      ['Evaluations (separate)', costOr(ops.evaluation_cost)],
      ['AI requests', number(ops.requests)],
      ['Input tokens', number(ops.input_tokens)],
      ['Output tokens', number(ops.output_tokens)],
    ]),
    text('All costs are estimates: measured tokens times Anthropic\'s list price. Token counts cover meetings, not evaluations.'
      + (ops.unknown_cost_runs ? ` ${plural(ops.unknown_cost_runs, 'failed request')} reported no usage, so the cost is unknown and not included.` : '')),
    el('h3', { textContent: 'Projected monthly AI cost' }),
    el('div', { className: 'project-row' },
      el('div', { className: 'field' }, el('label', { htmlFor: input.id, textContent: 'Expected meetings per month' }), input),
      ...[100, 1000, 5000, 10000].map((count) => actionButton(count.toLocaleString(), () => {
        input.value = count;
        perf.meetingsPerMonth = count;
        project();
      }, 'small'))),
    output,
    text('Assumes meetings of similar length and the same model. Hosting is not included.'),
  ]);
}

function reliabilitySection(ops) {
  const { reliability: health, meeting_latency: total } = ops;
  const row = (label, stats) => el('tr', {}, el('th', { scope: 'row', textContent: label }),
    ...[stats.average, stats.p50, stats.p95, stats.fastest, stats.slowest].map((value) => el('td', { textContent: secondsOr(value) })), el('td', { textContent: stats.count }));
  const recent = normalizeRuns(store.read('runs')).filter((run) => Number.isFinite(run.total_ms)).slice(-20);
  return section('Latency and reliability', health.requests ? `${percentOr(health.request_rate)} of ${plural(health.requests, 'request')} succeeded` : 'Recorded from your next meeting on', [
    factList('tiles', [
      ['Requests', health.requests],
      ['Successful', health.successful],
      ['Failed', health.failed],
      ['Request success rate', percentOr(health.request_rate)],
      ['Meeting success rate', percentOr(health.meeting_rate)],
      ['Timeouts', health.timeouts],
      ['Retries', health.retries],
      ['Fallbacks', health.fallbacks],
    ]),
    text('A meeting succeeds if any attempt at it succeeds, so one retry can mean a failed request but a successful meeting. Failures are recorded from this version on, in this browser only. This is not a measure of uptime.'),
    ...(health.errors.length ? [el('h3', { textContent: 'Errors' }), factList('facts', health.errors.map(([code, count]) => [ERROR_NAMES[code] || 'Other error', count]))] : []),
    el('h3', { textContent: 'How long it takes' }),
    el('div', { className: 'scroll-x', tabIndex: 0, role: 'region', ariaLabel: 'Latency table' }, el('table', { className: 'mini-table' },
      el('thead', {}, el('tr', {}, ...['', 'Average', 'Median (P50)', 'P95', 'Fastest', 'Slowest', 'Runs'].map((label) => el('th', { scope: 'col', textContent: label })))),
      el('tbody', {}, row('Whole meeting', total), row('Extraction (AI only)', ops.extraction_latency), row('Comparison (AI only)', ops.comparison_latency)))),
    ...(total.p99 !== null ? [text(`P99 for a whole meeting: ${secondsOr(total.p99)}.`, 'status')] : []),
    text(`"Whole meeting" is the wait from pressing Extract to seeing the review. Percentiles use the nearest-rank method. P95 needs ${MIN_RUNS.p95} runs and P99 needs ${MIN_RUNS.p99}, because with fewer they only repeat the slowest run.`),
    ...(recent.length ? [
      el('h3', { textContent: `Last ${plural(recent.length, 'meeting')}` }),
      lineChart(recent.map((run) => ({ value: run.total_ms, label: when(run.created_at) })), {
        max: Math.ceil(Math.max(...recent.map((run) => run.total_ms)) / 2000) * 2000, format: (ms) => secondsOr(ms), name: 'Processing time by meeting',
      }),
    ] : []),
  ]);
}

function privacySection(ops) {
  const { privacy } = ops;
  const ledgerItems = store.read('commitments').filter(Boolean);
  const verified = ledgerItems.filter((item) => item.human_verified).length;
  const quoted = ledgerItems.filter((item) => typeof item.source_quote === 'string' && item.source_quote).length;
  return section('Privacy and governance', privacy.runs ? `${plural(privacy.total, 'value')} masked in ${plural(privacy.runs, 'meeting')}` : 'Recorded from your next meeting on', [
    factList('tiles', [
      ...(privacy.runs ? [
        ['Emails masked', privacy.emails],
        ['Phone numbers masked', privacy.phones],
        ['Card number patterns masked', privacy.cards],
        ['Meetings with masked values', `${privacy.meetings_with_matches} of ${privacy.runs}`],
      ] : []),
      ['Ledger items checked by a person', `${verified} of ${ledgerItems.length}`],
      ['Ledger items with source evidence', `${quoted} of ${ledgerItems.length}`],
    ]),
    ...(privacy.older_runs || !privacy.runs ? [text('Masking is tracked for recent runs only. Earlier meetings were masked, but not counted.')] : []),
    el('details', { className: 'help' }, el('summary', { textContent: 'What is masked, sent and stored' }),
      el('ul', { className: 'plain-list' }, ...[
        'Masked automatically: email addresses, phone numbers and card number patterns, on our server, before the AI sees the notes.',
        'Can remain: names, addresses, company details and anything in an unusual format.',
        'Sent to Anthropic\'s Claude model: the masked notes and meeting date. For comparisons, up to 10 related ledger commitments, masked the same way.',
        'Stored in this browser: meeting titles and dates, commitments with their source sentence and history, and these usage records. Usage records hold counts, codes and timings, never notes, quotes or masked values.',
        'Limits: masking looks for common patterns. It is not full anonymization, so leave out anything sensitive.',
      ].map((line) => el('li', { textContent: line })))),
  ]);
}

function renderOverview() {
  const runs = store.read('runs');
  const ops = operationalMetrics(runs, scoredRuns());
  const people = reviewMetrics(store.read('reviews'), store.read('commitments'));
  $('view-overview').replaceChildren(
    headlineCards(ops, people),
    publishedPanel(),
    el('div', { className: 'scope' }, el('h2', { textContent: 'Your activity in this browser' }), text('Operational metrics from this browser. Other visitors have their own.')),
    reviewSection(people), confidenceSection(people), crossMeetingSection(ops), costSection(ops), reliabilitySection(ops), privacySection(ops));
}

/* Evaluations */

const STATUS_BADGE = {
  passed: ['Passed', 'success', 'icon-check'],
  partial: ['Partial', 'warning', 'icon-alert'],
  failed: ['Failed', 'danger', 'icon-close'],
  error: ['Error', 'danger', 'icon-alert-circle'],
};

const lastCost = (dataset) => newestResult(dataset)?.run.cost_usd;

function runPanel() {
  const names = Object.keys(DATASETS);
  const button = (label, datasets, className) => {
    const costs = datasets.map(lastCost);
    const node = actionButton(label, () => runEvaluations(datasets, costs.every(Number.isFinite) ? sumOf(costs, (cost) => cost) : null), className);
    node.disabled = perf.running;
    return node;
  };
  const status = text(perf.message, 'status');
  status.setAttribute('role', 'status');
  const error = text(perf.error, 'error');
  error.setAttribute('role', 'alert');
  return el('section', { className: 'panel' },
    el('div', { className: 'view-tabs small', role: 'group', ariaLabel: 'Dataset' }, ...names.map((dataset) => {
      const tab = el('button', { type: 'button', textContent: DATASETS[dataset].label });
      tab.setAttribute('aria-pressed', String(perf.dataset === dataset));
      tab.addEventListener('click', () => {
        Object.assign(perf, { dataset, source: null });
        renderEvaluations();
        $('view-evaluations').querySelector('.view-tabs [aria-pressed="true"]').focus();
      });
      return tab;
    })),
    text(DATASETS[perf.dataset].about, 'status'),
    ...(perf.canRun ? [
      el('div', { className: 'card-actions' }, button(`Run ${DATASETS[perf.dataset].label.toLowerCase()} evaluation`, [perf.dataset], 'confirm'), button('Run all three', names)),
      text('Runs only when you ask, and uses paid AI requests. "Run all three" keeps the scores separate, because one combined number would hide the weaker set.'),
    ] : [text('New runs are switched off on this site to control cost. The published results below are real runs.', 'status')]),
    status, error);
}

async function runEvaluations(datasets, expectedCost) {
  if (perf.running) return;
  const cost = expectedCost === null ? 'The cost is not known yet.' : `Based on the last run, it costs about ${dollars(expectedCost)}.`;
  if (!confirm(`This makes real, paid AI requests. ${cost} Continue?`)) return;
  perf.running = true;
  perf.error = '';
  const done = [];
  for (const dataset of datasets) {
    const { label, url } = DATASETS[dataset];
    perf.message = `Running the ${label.toLowerCase()} evaluation. This can take up to a minute.`;
    renderEvaluations();
    const startedAt = new Date().toISOString();
    try {
      const { cases, ...summary } = await postJson(url, { dataset });
      perf.caseDetails.set(summary.started_at, cases);
      saveEval({ id: newId(), ...summary });
      done.push(`${label}: F1 ${percentOr(summary.f1, 'not measured')}${summary.status === 'partial' ? ` (partial, ${summary.cases_failed} of ${summary.cases_total} cases failed to run)` : ''}`);
      Object.assign(perf, { dataset, source: 'local' });
    } catch (error) {
      saveEval({ id: newId(), dataset, dataset_name: label, status: 'error', error_code: error.code || 'unknown', started_at: startedAt });
      perf.error = `${label}: ${error.message}`;
      break; // don't keep spending after a failure
    }
  }
  perf.running = false;
  perf.message = done.join('. ');
  if (currentScreen === 'stats') renderPerformance();
}

function saveEval(run) {
  try {
    store.write('evals', [...store.read('evals'), run].slice(-MAX_EVALS_KEPT));
  } catch {
    perf.error = 'The result could not be saved in this browser, so it will be lost when you refresh.';
  }
}

function scorePanel(run, source, previous) {
  const isMatching = run.dataset === 'matching';
  const what = isMatching ? 'matches' : 'commitments';
  const score = (key, label, meaning) => {
    const change = previous?.[key];
    const moved = Number.isFinite(change) ? ` ${change === 0 ? 'No change' : `${change > 0 ? '+' : '−'}${Math.abs(change * 100).toFixed(1)} percentage points`} since the previous run.` : '';
    const status = targetStatus(key, run[key], run.cases_total);
    return meter(label, run[key], { target: QUALITY_TARGETS[key], tone: status === 'Below target' ? 'warning' : 'success', note: `${meaning} ${status} (${percentOr(QUALITY_TARGETS[key])}).${moved}` });
  };
  return el('section', { className: 'panel' },
    el('h2', { textContent: `${DATASETS[run.dataset].label} results` }),
    text(`${sourceName(source)}, ${when(run.started_at)}`, 'status'),
    el('div', { className: 'meters' },
      score('precision', 'Precision', isMatching ? 'Of the matches the AI suggested, how many were right?' : 'Of the commitments identified by AI, how many were correct?'),
      score('recall', 'Recall', isMatching ? 'Of the expected matches, how many did the AI find?' : 'Of the expected commitments, how many did AI identify?'),
      score('f1', 'F1 score', 'A combined measure of precision and recall.')),
    factList('facts', [
      [`Correct ${what}`, `${run.matched} (true positives)`],
      [`Unexpected ${what}`, `${run.extra} (false positives)`],
      [`Missed ${what}`, `${run.missed} (false negatives)`],
      ['Expected in total', run.matched + run.missed],
      ['Predicted in total', run.matched + run.extra],
      ['Cases scored', `${run.cases_total - run.cases_failed} of ${run.cases_total}`],
      ['Estimated cost', costOr(run.cost_usd)],
      ['Average time per case', secondsOr(run.average_latency_ms)],
    ]),
    ...(run.holdout ? [text(`Holdout: F1 ${percentOr(run.holdout.f1)} on the ${run.holdout.cases} cases set aside and never used to adjust the prompt.`, 'status')] : []),
    text(`Model ${run.model}. Prompt version ${run.prompt_version}. Dataset version ${run.dataset_version}. Scoring version ${run.scoring_version}.`),
    text('Targets are goals set for this project, not an industry standard. A small, hand-written test set cannot guarantee results on real meetings.'));
}

const FIELD_NAMES = [
  ['identification', 'Commitment found', 'Similar wording, whoever the owner is.'],
  ['owner', 'Owner', 'Where an owner is expected.'],
  ['due_date', 'Due date', 'Exact date, where one is expected.'],
  ['due_date_explicit', 'Written dates', 'Such as "January 15".'],
  ['due_date_relative', 'Relative dates', 'Such as "next Friday".'],
  ['priority', 'Priority', 'Only where the notes make it clear.'],
  ['missing_owner', 'Missing owner noticed', 'Left empty instead of guessed.'],
  ['missing_due_date', 'Missing date noticed', 'Left empty instead of guessed.'],
  ['source_quote', 'Quote found in the notes', 'Exact words. Only spacing and quote marks may differ.'],
];

function fieldPanel(run) {
  const bar = (name, field, note, key) => meter(name, fieldRate(field), {
    detail: field?.total ? `${field.right} / ${field.total}` : 'Not measured', note, target: QUALITY_TARGETS[key],
    tone: field?.total && field.right < field.total * (QUALITY_TARGETS[key] || 0.85) ? 'warning' : 'success',
  });
  const share = (value) => ({ right: Math.round(value * run.matched), total: Number.isFinite(value) ? run.matched : 0 });
  const bars = run.dataset === 'matching' ? [
    bar('Right existing commitment', share(run.selection_accuracy), 'Pointed to exactly the expected item.'),
    bar('Right kind of change', share(run.relationship_accuracy), 'Such as deadline change or completion.'),
    bar('Right new values', { right: run.fields_right, total: run.fields_total }, 'For blockers, only that one was found.'),
  ] : FIELD_NAMES.map(([key, name, note]) => bar(name, run.fields[key], note, key));
  return el('section', { className: 'panel' }, el('h2', { textContent: 'Field-level accuracy' }),
    el('div', { className: 'meters' }, ...bars),
    text(run.dataset === 'matching' ? 'Counted over the matches that were found.'
      : 'Commitments are paired by wording alone here, so a wrong owner counts as wrong instead of dropping out. Owner, date and priority are counted over the commitments that were found.'));
}

const describeItem = (item) => (item ? `${item.text} (${item.owner || 'Unassigned'}, ${item.due_date ? shortDate(item.due_date) : 'no date'}${item.priority ? `, ${item.priority} priority` : ''})` : 'Nothing');

function comparison(expected, predicted, problems = []) {
  return el('div', { className: `compare ${problems.length ? 'has-problem' : ''}` },
    el('div', {}, text('Expected'), el('p', { textContent: expected })),
    el('div', {}, text('AI answer'), el('p', { textContent: predicted })),
    ...(problems.length ? [text(problems.join(', '), 'problem')] : []));
}

function caseDetails(item) {
  const notes = [el('h3', { textContent: 'Test notes (made up)' }), el('p', { className: 'eval-notes', textContent: item.notes })];
  if (item.status === 'error') return [...notes, text(item.error, 'error')];
  const wrongNames = { owner: 'Wrong owner', due_date: 'Wrong due date', priority: 'Wrong priority' };
  const rows = item.names
    ? [
      ...item.matched.map(({ expected, predicted }) => comparison(describeMatch(expected, item.names), describeMatch(predicted, item.names), expected.relationship === predicted.relationship ? [] : ['Different kind of change'])),
      ...item.missed.map((match) => comparison(describeMatch(match, item.names), 'No match', ['Missed'])),
      ...item.extra.map((match) => comparison('No match', describeMatch(match, item.names), ['Unexpected match'])),
    ]
    : [
      ...item.aligned.map(({ expected, predicted, checks }) => comparison(describeItem(expected), describeItem(predicted), [
        ...Object.keys(wrongNames).filter((key) => checks[key] === false).map((key) => wrongNames[key]),
        ...(item.unsupported.some((other) => other.source_quote === predicted.source_quote && other.text === predicted.text) ? ['Quote is not word for word in the notes'] : []),
      ])),
      ...item.not_found.map((expected) => comparison(describeItem(expected), 'Nothing', ['Missed'])),
      ...item.unexpected.map((predicted) => comparison('Nothing', describeItem(predicted), ['Unexpected'])),
    ];
  return [...notes, ...(rows.length ? rows : [text('Nothing was expected, and the AI found nothing.', 'status')])];
}

function casesPanel(run, source) {
  const cases = source === 'published' ? run.cases : perf.caseDetails.get(run.started_at);
  const heading = el('h2', { textContent: 'Case by case' });
  if (!cases) return el('section', { className: 'panel' }, heading, text('Case details are kept only until you refresh the page. Run it again to see them, or switch to the published benchmark.', 'status'));
  const problems = cases.filter((item) => item.status !== 'passed');
  const visible = perf.attentionOnly ? problems : cases;
  const filter = el('input', { type: 'checkbox', id: 'attention-only', checked: perf.attentionOnly });
  filter.addEventListener('change', () => {
    perf.attentionOnly = filter.checked;
    renderEvaluations();
    $('attention-only').focus();
  });
  const isMatching = run.dataset === 'matching';
  const name = (id) => capitalize(id.replaceAll('-', ' '));
  const count = (item, ...keys) => (item.status === 'error' ? DASH : String(sumOf(keys, (key) => item[key].length)));
  const columns = ['Scenario', ...(isMatching ? [] : ['Category']), 'Expected', 'Extracted', 'Matched', 'Missing', 'Extra', 'Result'];
  return el('section', { className: 'panel' }, heading,
    el('div', { className: 'checkbox' }, filter, el('label', { htmlFor: filter.id, textContent: `Show only cases requiring attention (${problems.length})` })),
    visible.length ? dataTable('Evaluation cases', columns, visible.map((item) => ({
      label: name(item.id),
      cells: [name(item.id) + (item.holdout ? ' (holdout)' : ''), ...(isMatching ? [] : [item.category || 'General']),
        count(item, 'matched', 'missed'), count(item, 'matched', 'extra'), count(item, 'matched'), count(item, 'missed'), count(item, 'extra'), badge(...STATUS_BADGE[item.status])],
      details: () => caseDetails(item),
    }))) : text('Every case passed.', 'status'),
    text('Passed: everything found, with every checked detail right. Partial: some right, some not. Failed: nothing expected was found, or something was invented when nothing was expected. Error: the case did not run and is not in the scores.'));
}

function errorPanel(run) {
  if (!run.errors) return null;
  const names = { missed: 'Missed commitments', unexpected: 'Unexpected commitments', owner: 'Incorrect owners', due_date: 'Incorrect deadlines', priority: 'Incorrect priority', source_quote: 'Unsupported quotes', processing: 'Processing failures' };
  return el('section', { className: 'panel' }, el('h2', { textContent: 'Error breakdown' }),
    factList('tiles', Object.entries(names).map(([key, label]) => [label, run.errors[key]])),
    text('Paired by wording alone, so an item with the wrong owner appears once here. In precision and recall it counts as both a miss and an extra.'));
}

function historyPanel(run, previous) {
  const everything = [...scoredRuns(), ...perf.published.map((item) => ({ ...item, is_published: true }))];
  const comparable = comparableRuns(run, everything);
  const all = everything.filter((item) => item.dataset === run.dataset).sort((a, b) => b.started_at.localeCompare(a.started_at));
  const changes = previous ? [previous.model_changed && 'The model changed since the previous run.', previous.prompt_changed && 'The prompt changed since the previous run.'].filter(Boolean) : [];
  return el('section', { className: 'panel' }, el('h2', { textContent: 'Evaluation history' }),
    previous
      ? text(`F1 ${percentOr(run.f1)}, previously ${percentOr(previous.previous.f1)}. ${changes.join(' ') || 'Same model and prompt, so any difference is normal variation in AI answers.'}`, 'status')
      : text('No earlier run with the same cases and scoring rules to compare with.', 'status'),
    ...(comparable.length > 1 ? [lineChart(comparable.map((item) => ({ value: item.f1 ?? 0, label: when(item.started_at) })), { max: 1, format: percentOr, name: 'F1 by run' })] : []),
    el('div', { className: 'scroll-x', tabIndex: 0, role: 'region', ariaLabel: 'Evaluation history table' }, el('table', { className: 'mini-table' },
      el('thead', {}, el('tr', {}, ...['Run', 'F1', 'Precision', 'Recall', 'Cost', 'Status'].map((label) => el('th', { scope: 'col', textContent: label })))),
      el('tbody', {}, ...all.map((item) => el('tr', {},
        el('th', { scope: 'row', textContent: `${when(item.started_at)}${item.is_published ? ' (published)' : ''}` }),
        ...[percentOr(item.f1), percentOr(item.precision), percentOr(item.recall), costOr(item.cost_usd),
          item.status === 'partial' ? `Partial, ${item.cases_failed} failed` : 'Complete'].map((value) => el('td', { textContent: value }))))))),
    text('Partial runs are listed but never replace a complete result.'));
}

function methodPanel() {
  return el('details', { className: 'panel fold' }, el('summary', {}, el('h2', { textContent: 'How scoring works' })),
    el('ul', { className: 'plain-list fold-body' }, ...[
      'A prediction is correct when the owner matches and the wording is similar: at least half of the meaningful words are shared (a Dice score of 0.5). Each prediction can count only once, so duplicates are errors.',
      'Precision = correct ÷ (correct + unexpected). Recall = correct ÷ (correct + missed). F1 = 2 × precision × recall ÷ (precision + recall). Totals are added up over all cases first.',
      'Wording similarity is a simple rule. It can miss a good answer that uses very different words.',
      'The baseline has no priority or date-type labels, so those show as "Not measured" there.',
      'All cases are made up and were written for this project. These scores describe extraction on these tests, not the accuracy of the whole app.',
    ].map((line) => el('li', { textContent: line }))));
}

function renderEvaluations() {
  const local = latestLocal(perf.dataset);
  const published = latestPublished(perf.dataset);
  let shown = newestResult(perf.dataset);
  if (perf.source === 'local' && local) shown = { run: local, source: 'local' };
  if (perf.source === 'published' && published) shown = { run: published, source: 'published' };
  const parts = [runPanel()];
  if (!shown) parts.push(el('section', { className: 'panel empty-state' }, el('h2', { textContent: 'Not evaluated' }), text('There is no complete result for this dataset yet.', 'status')));
  else {
    const { run, source } = shown;
    if (local && published) {
      const other = source === 'local' ? 'published' : 'local';
      parts.push(el('div', { className: 'source-row' }, text(`Showing: ${sourceName(source)}`, 'status'),
        actionButton(other === 'local' ? 'Show your latest run' : 'Show published benchmark', () => {
          perf.source = other;
          renderEvaluations();
        }, 'small')));
    }
    const previous = compareWithPrevious(run, [...scoredRuns(), ...perf.published]);
    parts.push(scorePanel(run, source, previous), fieldPanel(run), errorPanel(run), casesPanel(run, source), historyPanel(run, previous));
  }
  $('view-evaluations').replaceChildren(...parts.filter(Boolean), methodPanel());
}

const RELATIONSHIP_NAMES = {
  POSSIBLE_DUPLICATE: 'Same commitment', DEADLINE_CHANGED: 'Deadline change', OWNER_CHANGED: 'Ownership change',
  PRIORITY_CHANGED: 'Priority change', COMPLETION_REPORTED: 'Completed', BLOCKER_REPORTED: 'Blocked',
  MULTIPLE_CHANGES: 'Several changes', UNCERTAIN: 'Unclear, ask a person',
};

function describeMatch(match, names) {
  const values = Object.entries(match.changes).map(([key, value]) => {
    if (key === 'completed') return `finished ${value.on ? shortDate(value.on) : '(no date)'}`;
    return key === 'due_date' ? shortDate(value) : value;
  });
  return `${RELATIONSHIP_NAMES[match.relationship]}: ${match.candidate_ids.map((id) => names[id]).join(' or ')}${values.length ? ` (${values.join(', ')})` : ''}`;
}

/* Run History */

const STAGE_NAMES = {
  masking: 'Sensitive data masking', model: 'AI model call', output_validation: 'Checking the AI\'s answer', review_preparation: 'Review preparation',
};

function historyEntries() {
  const titles = meetingsById();
  const runs = normalizeRuns(store.read('runs')).map((run) => ({
    ...run,
    at: run.created_at,
    title: titles.get(run.meeting_id) || (run.meeting_id ? 'Unknown meeting' : 'Not completed'),
  }));
  const evals = evalRuns().map((run) => ({
    ...run, type: 'evaluation', at: run.started_at, title: `${run.dataset_name} evaluation`,
    status: run.status === 'complete' ? 'success' : run.status,
    input_tokens: run.usage?.input_tokens ?? null, output_tokens: run.usage?.output_tokens ?? null, latency_ms: run.duration_ms ?? null,
  }));
  return [...runs, ...evals].filter((run) => localDay(run.at)).sort((a, b) => new Date(b.at) - new Date(a.at));
}

function runDetails(run) {
  const facts = [
    ['Run ID', run.id],
    ['Workflow ID', run.correlation_id],
    ['Operation', OPERATIONS[run.type]],
    ['Model', run.model],
    ['Prompt version', run.prompt_version],
    ['Attempt', run.attempt],
    ['Error', run.error_code && (ERROR_NAMES[run.error_code] || 'Other error')],
    ['Commitments found', run.commitments],
    ['Needed human review', run.needs_review],
    ['Values masked', run.masked && run.masked.emails + run.masked.phones + run.masked.cards],
    ['Candidates checked', run.candidates],
    ['Matches suggested', run.matches],
    ['F1', run.type === 'evaluation' && run.status !== 'error' && percentOr(run.f1)],
    ['Cases', run.type === 'evaluation' && run.cases_total && `${run.cases_total - run.cases_failed} of ${run.cases_total} scored`],
    ['Server request', Number.isFinite(run.round_trip_ms) && `${number(run.round_trip_ms)} ms`],
    ['Whole meeting', Number.isFinite(run.total_ms) && `${number(run.total_ms)} ms`],
  ].filter(([, value]) => value !== null && value !== undefined && value !== false && value !== '');
  const stages = run.stages || [];
  return [
    factList('facts', facts),
    ...(stages.length ? [el('h3', { textContent: 'Measured steps' }),
      el('ol', { className: 'stages' }, ...stages.map(({ name, ms }) => el('li', {}, el('span', { textContent: STAGE_NAMES[name] || name }), el('strong', { textContent: `${number(ms)} ms` }))))] : []),
    ...(run.type !== 'evaluation' && !run.is_tracked ? [text('Saved by an earlier version, which did not record steps or masking.')] : []),
    ...(run.correlation_id ? [text('Requests with the same workflow ID belong to the same meeting.')] : []),
  ];
}

function renderHistory() {
  const filters = perf.history;
  const entries = historyEntries();
  const container = $('view-history');
  if (!entries.length) {
    container.replaceChildren(el('section', { className: 'panel empty-state' }, el('h2', { textContent: 'No runs yet' }), text('Each AI request you make will be listed here with its cost and timing.', 'status')));
    return;
  }
  const list = el('div', {});
  const draw = () => {
    const search = filters.search.trim().toLowerCase();
    const visible = entries.filter((run) => {
      const day = localDay(run.at);
      return (!search || `${run.title} ${OPERATIONS[run.type]} ${run.id}`.toLowerCase().includes(search))
        && (filters.operation === 'all' || run.type === filters.operation)
        && (filters.model === 'all' || run.model === filters.model)
        && (filters.status === 'all' || run.status === filters.status)
        && (!filters.from || day >= filters.from) && (!filters.to || day <= filters.to);
    });
    const badges = { success: ['Success', 'success', 'icon-check'], error: ['Failed', 'danger', 'icon-close'], partial: ['Partial', 'warning', 'icon-alert'] };
    const status = text(`Showing ${Math.min(filters.shown, visible.length)} of ${plural(entries.length, 'run')}`, 'status');
    status.setAttribute('role', 'status');
    list.replaceChildren(status,
      visible.length ? dataTable('Processing history', ['Time', 'Meeting', 'Operation', 'Model', 'Input tokens', 'Output tokens', 'Est. cost', 'AI time', 'Status'],
        visible.slice(0, filters.shown).map((run) => ({
          label: `${run.title}, ${when(run.at)}`,
          cells: [when(run.at), run.title, OPERATIONS[run.type], run.model || DASH, number(run.input_tokens), number(run.output_tokens),
            run.status === 'error' ? DASH : formatCost(run.cost_usd), secondsOr(run.latency_ms), badge(...badges[run.status])],
          details: () => runDetails(run),
        }))) : text('No runs match these filters.', 'status'),
      ...(visible.length > filters.shown ? [actionButton('Show more', () => {
        filters.shown += HISTORY_PAGE;
        draw();
      })] : []));
  };
  const control = (key, label, node) => {
    node.id = `history-${key}`;
    node.value = filters[key];
    node.addEventListener('input', () => {
      Object.assign(filters, { [key]: node.value, shown: HISTORY_PAGE });
      draw();
    });
    return el('div', { className: 'field' }, el('label', { htmlFor: node.id, textContent: label }), node);
  };
  const select = (options) => el('select', {}, ...options.map(([value, label]) => el('option', { value, textContent: label })));
  const models = [...new Set(entries.map((run) => run.model).filter(Boolean))];
  if (filters.model !== 'all' && !models.includes(filters.model)) filters.model = 'all';
  container.replaceChildren(el('div', { className: 'history-filters' },
    control('search', 'Search', el('input', { type: 'search', placeholder: 'Meeting or run ID', autocomplete: 'off' })),
    control('operation', 'Operation', select([['all', 'All'], ...Object.entries(OPERATIONS)])),
    control('model', 'Model', select([['all', 'All'], ...models.map((model) => [model, model])])),
    control('status', 'Status', select([['all', 'All'], ['success', 'Success'], ['partial', 'Partial'], ['error', 'Failed']])),
    control('from', 'From', el('input', { type: 'date' })),
    control('to', 'To', el('input', { type: 'date' }))), list,
  text(`The latest ${MAX_RUNS_KEPT} requests are kept, in this browser only. For evaluations, AI time is the whole run.`));
  draw();
}

/* Views, loading and export */

const RENDERERS = { overview: renderOverview, evaluations: renderEvaluations, history: renderHistory };

function renderPerformance() {
  for (const view of Object.keys(RENDERERS)) {
    $(`view-${view}`).hidden = view !== perf.view;
    if (view !== perf.view) $(`view-${view}`).replaceChildren();
  }
  for (const tab of document.querySelectorAll('[data-view]')) tab.setAttribute('aria-pressed', String(tab.dataset.view === perf.view));
  RENDERERS[perf.view]();
}

function showView(view) {
  perf.view = view;
  renderPerformance();
  document.querySelector(`[data-view="${view}"]`).focus({ preventScroll: true });
}

async function fetchJson(url) {
  try {
    const response = await fetch(url);
    return response.ok ? await response.json() : null;
  } catch {
    return null;
  }
}

// The server decides whether evaluations can run. Hiding the buttons is only a courtesy.
async function openStats() {
  renderPerformance();
  const [benchmark, access] = await Promise.all([
    perf.published.length ? null : fetchJson('eval/benchmark-results.json'),
    fetchJson('/api/eval'),
  ]);
  const canRun = access?.enabled === true;
  const isNew = Array.isArray(benchmark?.results);
  if (isNew) perf.published = Object.keys(DATASETS).map((dataset) => benchmark.results.find((run) => run.dataset === dataset && run.status === 'complete')).filter(Boolean);
  if (!isNew && canRun === perf.canRun) return;
  perf.canRun = canRun;
  if (perf.view !== 'history') renderPerformance();
}

function exportReport() {
  const report = buildReport({
    runs: store.read('runs'),
    evals: scoredRuns(),
    published: perf.published,
    reviews: store.read('reviews'),
    commitments: store.read('commitments'),
    now: new Date().toISOString(),
  });
  const url = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' }));
  el('a', { href: url, download: `handoff-ai-performance-${todayIso()}.json` }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  toast('Report downloaded.');
}

for (const tab of document.querySelectorAll('[data-view]')) tab.addEventListener('click', () => showView(tab.dataset.view));
$('export-report').addEventListener('click', exportReport);
