const CONFIRM_THRESHOLD = 70;
const $ = (id) => document.getElementById(id);

/* Storage */

const store = {
  read(name) {
    try {
      return JSON.parse(localStorage.getItem(`handoff.${name}`)) || [];
    } catch {
      return [];
    }
  },
  write(name, records) {
    localStorage.setItem(`handoff.${name}`, JSON.stringify(records));
  },
  append(name, records) {
    this.write(name, [...this.read(name), ...records]);
  },
};

// crypto.randomUUID needs https, which a phone on the local network won't have
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 10);

function todayIso(now = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function formatDate(iso) {
  if (!iso) return 'No date';
  const [year, month, day] = iso.split('-').map(Number);
  return new Date(year, month - 1, day).toLocaleDateString(undefined, {
    weekday: 'short', month: 'short', day: 'numeric', year: 'numeric',
  });
}

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

/* Navigation */

function showScreen(name) {
  if (name === 'capture') showIfExtractionIsOff();
  if (name === 'ledger') openLedger();
  if (name === 'stats') openStats();
  for (const screen of ['capture', 'review', 'ledger', 'stats']) $(`screen-${screen}`).hidden = screen !== name;
  for (const tab of document.querySelectorAll('.tab')) {
    if (tab.dataset.screen === name) tab.setAttribute('aria-current', 'page');
    else tab.removeAttribute('aria-current');
  }
  window.scrollTo(0, 0);
  $(`screen-${name}`).querySelector('h1').focus({ preventScroll: true });
}

for (const tab of document.querySelectorAll('.tab[data-screen]')) {
  tab.addEventListener('click', () => showScreen(tab.dataset.screen));
}

/* Capture */

// defaultValue, so that resetting the form goes back to today
$('date').defaultValue = todayIso();

// The server enforces the switch. This only saves people a wasted click.
async function showIfExtractionIsOff() {
  let off = false;
  try {
    const response = await fetch('/api/extract');
    off = (await response.json()).enabled === false;
  } catch {
    // Leave the button on. Pressing it will show the real error.
  }
  $('extract-off').hidden = !off;
  $('extract').disabled = off;
}

function setLoading(loading) {
  $('capture-fields').disabled = loading;
  $('extract').classList.toggle('loading', loading);
  $('extract').textContent = loading ? 'Extracting…' : 'Extract commitments';
  $('capture-status').textContent = loading ? 'Reading your notes. Longer transcripts take longer.' : '';
}

$('file').addEventListener('change', async (event) => {
  const file = event.target.files[0];
  if (!file) return;
  $('capture-error').textContent = '';
  if (!/\.(txt|md)$/i.test(file.name)) {
    $('capture-error').textContent = 'Only .txt and .md files are supported.';
    event.target.value = '';
    return;
  }
  try {
    $('notes').value = await file.text();
  } catch {
    $('capture-error').textContent = 'That file could not be read.';
  }
});

async function postJson(url, body) {
  let response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch {
    throw new Error('Could not reach the server. Check your connection and try again.');
  }
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) {
    throw new Error(data?.error || 'Something went wrong. Please try again.');
  }
  return data;
}

$('capture-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const title = $('title').value.trim();
  const notes = $('notes').value.trim();
  const date = $('date').value;
  $('capture-error').textContent = '';
  if (!title || !date || !notes) {
    $('capture-error').textContent = 'Add a meeting title, date and some notes first.';
    return;
  }
  const unsaved = review.items.filter((item) => item.state !== 'dismissed').length;
  if (unsaved && !confirm(`${unsaved} reviewed or waiting commitments are not in the ledger yet. Replace them?`)) return;

  setLoading(true);
  try {
    const result = await postJson('/api/extract', { notes, meeting_date: date });
    const createdAt = new Date().toISOString();
    const meeting = { id: newId(), title, date, created_at: createdAt };
    const run = {
      id: newId(),
      meeting_id: meeting.id,
      model: result.model,
      input_tokens: result.usage.input_tokens,
      output_tokens: result.usage.output_tokens,
      cost_usd: result.cost_usd,
      latency_ms: result.latency_ms,
      created_at: createdAt,
    };
    startReview(meeting, result.commitments);
    try {
      store.append('meetings', [meeting]);
      store.append('runs', [run]);
    } catch {
      $('review-error').textContent = 'This browser is blocking storage, so nothing can be saved.';
    }
    $('capture-form').reset();
    showScreen('review');
  } catch (error) {
    $('capture-error').textContent = error.message;
  } finally {
    setLoading(false);
  }
});

/* Review */

const review = { meeting: null, items: [], added: 0 };
const needsConfirmation = (item) => item.confidence < CONFIRM_THRESHOLD;

function startReview(meeting, commitments) {
  review.meeting = meeting;
  review.added = 0;
  review.items = commitments
    .map((commitment) => ({ ...commitment, id: newId(), state: 'pending', editing: false }))
    .sort((a, b) => needsConfirmation(b) - needsConfirmation(a));
  $('review-error').textContent = '';
  $('cards').replaceChildren(...review.items.map(renderCard));
  updateReview();
}

function updateReview() {
  const count = (state) => review.items.filter((item) => item.state === state).length;
  const confirmed = count('confirmed');
  const pending = count('pending');
  const editing = review.items.some((item) => item.editing);

  let summary = 'Nothing to review yet. Capture a meeting first.';
  if (review.meeting) {
    const { title } = review.meeting;
    if (review.items.length) summary = `From ${title}. Confirm the ones that are right.`;
    else if (review.added) summary = `All done with ${title}.`;
    else summary = `No commitments found in ${title}.`;
  }
  $('review-summary').textContent = summary;

  $('review-actions').hidden = !review.items.length && !review.added;
  $('add').hidden = !review.items.length;
  $('add').disabled = !confirmed || editing;

  let status = `${confirmed} confirmed, ${pending} to review`;
  if (editing) status = 'Save or cancel your edit first.';
  else if (review.added && !confirmed) {
    status = `${review.added} added to the ledger.${pending ? ` ${pending} still to review.` : ''}`;
  }
  $('review-status').textContent = status;
}

function refreshCard(item, card) {
  const next = renderCard(item);
  card.replaceWith(next);
  next.querySelector('input, textarea, button').focus();
  updateReview();
}

function renderCard(item) {
  const card = el('li', { className: `card ${item.state}` });
  const update = (changes) => {
    Object.assign(item, changes);
    refreshCard(item, card);
  };
  card.append(...(item.editing ? editView(item, update) : readView(item, update)));
  return card;
}

function actionButton(label, onClick, extraClass = '') {
  const button = el('button', { type: 'button', className: `secondary ${extraClass}`, textContent: label });
  button.addEventListener('click', onClick);
  return button;
}

function sourceQuote(item) {
  return item.source_quote ? [el('blockquote', { className: 'quote', textContent: item.source_quote })] : [];
}

function readView(item, update) {
  const nodes = [];
  const badge = { confirmed: 'Confirmed', dismissed: 'Dismissed' }[item.state]
    || (needsConfirmation(item) ? 'Needs confirmation' : '');
  if (badge) nodes.push(el('p', { className: 'badge', textContent: badge }));
  nodes.push(el('p', { className: 'card-text', textContent: item.text }), ...sourceQuote(item));

  const facts = [
    ['Owner', item.owner || 'Unassigned'],
    ['Due', formatDate(item.due_date)],
    ['Priority', item.priority[0].toUpperCase() + item.priority.slice(1)],
    ['Confidence', `${item.confidence}%`],
  ];
  nodes.push(el('dl', { className: 'facts' }, ...facts.map(([name, value]) =>
    el('div', {}, el('dt', { textContent: name }), el('dd', { textContent: value })))));

  const edit = actionButton('Edit', () => update({ editing: true }));
  const undo = actionButton('Undo', () => update({ state: 'pending' }));
  const actions = {
    pending: [
      actionButton('Confirm', () => update({ state: 'confirmed' }), 'confirm'),
      edit,
      actionButton('Dismiss', () => update({ state: 'dismissed' })),
    ],
    confirmed: [undo, edit],
    dismissed: [undo],
  }[item.state];
  nodes.push(el('div', { className: 'card-actions' }, ...actions));
  return nodes;
}

function editView(item, update) {
  const field = (label, input) => {
    input.id = `${item.id}-${label.toLowerCase().replace(' ', '-')}`;
    return [el('label', { htmlFor: input.id, textContent: label }), input];
  };
  const text = el('textarea', { rows: 3, required: true, value: item.text });
  const owner = el('input', { type: 'text', value: item.owner || '', autocomplete: 'off' });
  const due = el('input', { type: 'date', value: item.due_date || '' });
  const priority = el('select', {}, ...['high', 'medium', 'low'].map((value) =>
    el('option', { value, textContent: value[0].toUpperCase() + value.slice(1) })));
  priority.value = item.priority;

  const form = el('form', {},
    ...sourceQuote(item),
    ...field('Commitment', text),
    ...field('Owner', owner),
    ...field('Due date', due),
    ...field('Priority', priority),
    el('div', { className: 'card-actions' },
      el('button', { type: 'submit', className: 'secondary confirm', textContent: 'Save' }),
      actionButton('Cancel', () => update({ editing: false }))));

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!text.value.trim()) {
      text.value = '';
      text.reportValidity();
      return;
    }
    update({
      text: text.value.trim(),
      owner: owner.value.trim() || null,
      due_date: due.value || null,
      priority: priority.value,
      editing: false,
    });
  });
  return [form];
}

$('add').addEventListener('click', () => {
  const confirmed = review.items.filter((item) => item.state === 'confirmed');
  const createdAt = new Date().toISOString();
  $('review-error').textContent = '';
  try {
    store.append('commitments', confirmed.map((item) => ({
      id: item.id,
      meeting_id: review.meeting.id,
      text: item.text,
      owner: item.owner,
      due_date: item.due_date,
      priority: item.priority,
      confidence: item.confidence,
      status: 'open',
      created_at: createdAt,
      done_at: null,
    })));
  } catch {
    $('review-error').textContent = 'Could not save. This browser is blocking storage or it is full.';
    return;
  }
  review.added += confirmed.length;
  review.items = review.items.filter((item) => item.state === 'pending');
  $('cards').replaceChildren(...review.items.map(renderCard));
  updateReview();
});

/* Ledger */

const GROUPS = [['overdue', 'Overdue'], ['open', 'Open'], ['done', 'Done']];

// Overdue is worked out from the due date, never stored, so it can't go stale
function ledgerStatus(commitment) {
  if (commitment.status === 'done') return 'done';
  return commitment.due_date && commitment.due_date < todayIso() ? 'overdue' : 'open';
}

function localIso(timestamp) {
  return todayIso(new Date(timestamp));
}

// Days since the meeting. The count stops when the item is done.
function ageInDays(commitment) {
  const start = commitment.meeting_date || localIso(commitment.created_at);
  const end = commitment.done_at ? localIso(commitment.done_at) : todayIso();
  return Math.max(0, Math.round((Date.parse(end) - Date.parse(start)) / 86400000));
}

function readLedger() {
  const meetings = new Map(store.read('meetings').map((meeting) => [meeting.id, meeting]));
  return store.read('commitments').map((commitment) => {
    const meeting = meetings.get(commitment.meeting_id);
    return {
      ...commitment,
      group: ledgerStatus(commitment),
      meeting_title: meeting?.title || 'Unknown meeting',
      meeting_date: meeting?.date,
    };
  });
}

const byDueDate = (a, b) => (a.due_date || '9999').localeCompare(b.due_date || '9999');
const byDoneDate = (a, b) => (b.done_at || '').localeCompare(a.done_at || '');

const ownerValue = (commitment) => (commitment.owner ? `name:${commitment.owner}` : 'none');

function matchesOwner(commitment) {
  const selected = $('filter-owner').value;
  return selected === 'all' || ownerValue(commitment) === selected;
}

function renderOwnerFilter(items) {
  const selected = $('filter-owner').value || 'all';
  const names = [...new Set(items.map((item) => item.owner).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  const options = [['all', 'Everyone'], ...names.map((name) => [`name:${name}`, name])];
  if (items.some((item) => !item.owner)) options.push(['none', 'Unassigned']);
  $('filter-owner').replaceChildren(...options.map(([value, textContent]) => el('option', { value, textContent })));
  $('filter-owner').value = options.some(([value]) => value === selected) ? selected : 'all';
}

function openLedger() {
  $('ledger-status').textContent = '';
  $('ledger-error').textContent = '';
  renderLedger();
}

function renderLedger() {
  const items = readLedger();
  renderOwnerFilter(items);
  const count = (group) => items.filter((item) => item.group === group).length;
  $('ledger-summary').textContent = items.length
    ? `${count('overdue')} overdue, ${count('open')} open, ${count('done')} done.`
    : 'Nothing here yet. Confirm commitments in Review, then add them to the ledger.';
  $('ledger-filters').hidden = !items.length;
  $('ledger-actions').hidden = !items.length;

  const status = $('filter-status').value;
  const visible = items.filter((item) => matchesOwner(item) && (status === 'all' || item.group === status));
  const sections = GROUPS.flatMap(([group, title]) => {
    const rows = visible.filter((item) => item.group === group).sort(group === 'done' ? byDoneDate : byDueDate);
    if (!rows.length) return [];
    return [el('section', { className: `group ${group}` },
      el('h2', { textContent: `${title} (${rows.length})` }),
      el('ul', { className: 'rows' }, ...rows.map(renderRow)))];
  });
  if (items.length && !sections.length) {
    sections.push(el('p', { className: 'lede', textContent: 'No commitments match these filters.' }));
  }
  $('ledger-groups').replaceChildren(...sections);
  $('copy').disabled = !items.some((item) => item.group !== 'done' && matchesOwner(item));
}

function renderRow(item) {
  const checkbox = el('input', { type: 'checkbox', id: `done-${item.id}`, checked: item.group === 'done' });
  checkbox.addEventListener('change', () => setDone(item, checkbox.checked));
  const remove = el('button', { type: 'button', className: 'delete', textContent: 'Delete' });
  remove.setAttribute('aria-label', `Delete: ${item.text}`);
  remove.addEventListener('click', () => deleteCommitment(item));
  const age = ageInDays(item);
  const due = el('span', { className: 'due', textContent: item.due_date ? `Due ${formatDate(item.due_date)}` : 'No due date' });
  return el('li', { className: 'row' },
    checkbox,
    el('div', {},
      el('label', { htmlFor: checkbox.id, textContent: item.text }),
      el('p', { className: 'row-meta' }, el('span', { textContent: item.owner || 'Unassigned' }), due),
      el('p', { className: 'row-meta' },
        el('span', { textContent: item.meeting_title }),
        el('span', { textContent: `${age} ${age === 1 ? 'day' : 'days'} old` }))),
    remove);
}

function setDone(item, done) {
  $('ledger-error').textContent = '';
  $('ledger-status').textContent = '';
  try {
    store.write('commitments', store.read('commitments').map((commitment) => (commitment.id === item.id
      ? { ...commitment, status: done ? 'done' : 'open', done_at: done ? new Date().toISOString() : null }
      : commitment)));
    $('ledger-status').textContent = done ? 'Marked done.' : 'Reopened.';
  } catch {
    $('ledger-error').textContent = 'Could not save. This browser is blocking storage or it is full.';
  }
  renderLedger();
  // The row may have moved group or been filtered out
  ($(`done-${item.id}`) || $('filter-status')).focus({ preventScroll: true });
}

function deleteCommitment(item) {
  if (!confirm(`Delete "${item.text}"? This can't be undone.`)) return;
  $('ledger-error').textContent = '';
  $('ledger-status').textContent = '';
  try {
    store.write('commitments', store.read('commitments').filter((commitment) => commitment.id !== item.id));
    $('ledger-status').textContent = 'Deleted.';
  } catch {
    $('ledger-error').textContent = 'Could not delete. This browser is blocking storage.';
  }
  renderLedger();
  $('screen-ledger').querySelector('h1').focus({ preventScroll: true });
}

async function copyText(text) {
  if (navigator.clipboard) return navigator.clipboard.writeText(text);
  // The clipboard API needs https, which a phone on the local network won't have
  const area = el('textarea', { value: text, readOnly: true, className: 'offscreen' });
  document.body.append(area);
  area.select();
  const copied = document.execCommand('copy');
  area.remove();
  if (!copied) throw new Error('Copy failed');
}

$('copy').addEventListener('click', async () => {
  const items = readLedger().filter((item) => item.group !== 'done' && matchesOwner(item)).sort(byDueDate);
  const lines = items.map((item) => {
    const due = item.due_date ? `due ${formatDate(item.due_date)}` : 'no due date';
    const overdue = item.group === 'overdue' ? ' (overdue)' : '';
    return `- ${item.text} | ${item.owner || 'Unassigned'} | ${due}${overdue} | ${item.meeting_title}`;
  });
  $('ledger-status').textContent = '';
  $('ledger-error').textContent = '';
  try {
    await copyText(lines.join('\n'));
    $('ledger-status').textContent = `Copied ${lines.length} open ${lines.length === 1 ? 'item' : 'items'}.`;
  } catch {
    $('ledger-error').textContent = 'Could not copy. Your browser blocked clipboard access.';
  }
});

for (const id of ['filter-owner', 'filter-status']) {
  $(id).addEventListener('change', openLedger);
}

/* Stats */

const formatCost = (usd) => `$${usd.toFixed(4)}`;
const formatPercent = (value) => `${Math.round(value * 100)}%`;

function factList(className, facts) {
  return el('dl', { className }, ...facts.map(([name, value]) =>
    el('div', {}, el('dt', { textContent: name }), el('dd', { textContent: value }))));
}

function renderRuns() {
  const titles = new Map(store.read('meetings').map((meeting) => [meeting.id, meeting.title]));
  const runs = store.read('runs').reverse();
  $('runs-empty').hidden = runs.length > 0;
  $('runs').hidden = !runs.length;
  $('runs').replaceChildren(...runs.map((run) => el('li', { className: 'run' },
    el('p', { className: 'run-title', textContent: titles.get(run.meeting_id) || 'Unknown meeting' }),
    el('p', { className: 'row-meta' },
      el('span', { textContent: new Date(run.created_at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) }),
      el('span', { textContent: run.model })),
    factList('facts', [
      ['Input tokens', run.input_tokens.toLocaleString()],
      ['Output tokens', run.output_tokens.toLocaleString()],
      ['Estimated cost', formatCost(run.cost_usd)],
      ['Latency', `${run.latency_ms.toLocaleString()} ms`],
    ]))));
}

function openStats() {
  renderRuns();
  showEvalIfEnabled();
}

// The server decides whether the eval is on. Hiding the card is only a courtesy.
async function showEvalIfEnabled() {
  try {
    const response = await fetch('/api/eval');
    $('eval-card').hidden = !(await response.json()).enabled;
  } catch {
    $('eval-card').hidden = true;
  }
}

function evalCaseSummary({ error, matched, missed, extra }) {
  if (error) return 'Did not run';
  const expected = matched.length + missed.length;
  const parts = [expected ? `${matched.length} of ${expected} found` : 'Nothing to find'];
  if (extra.length) parts.push(`${extra.length} extra`);
  const dates = matched.filter((pair) => pair.expected.due_date !== pair.predicted.due_date).length;
  if (dates) parts.push(`${dates} ${dates === 1 ? 'date differs' : 'dates differ'}`);
  return parts.join(', ');
}

function renderComparison(expected, predicted) {
  const describe = (item) => (item
    ? `${item.text} (${item.owner || 'Unassigned'}, ${formatDate(item.due_date)})`
    : 'Nothing');
  return factList('comparison', [['Expected', describe(expected)], ['AI found', describe(predicted)]]);
}

function renderEvalCase(evalCase) {
  const name = evalCase.id.replaceAll('-', ' ');
  const body = evalCase.error
    ? [el('p', { className: 'error', textContent: evalCase.error })]
    : [
      ...evalCase.matched.map((pair) => renderComparison(pair.expected, pair.predicted)),
      ...evalCase.missed.map((item) => renderComparison(item, null)),
      ...evalCase.extra.map((item) => renderComparison(null, item)),
    ];
  if (!body.length) body.push(el('p', { className: 'status', textContent: 'No commitments expected, and the AI found none.' }));
  return el('details', { className: 'eval-case' },
    el('summary', {},
      el('span', { className: 'eval-name', textContent: name[0].toUpperCase() + name.slice(1) }),
      el('span', { className: 'eval-result', textContent: evalCaseSummary(evalCase) })),
    el('p', { className: 'quote eval-notes', textContent: evalCase.notes }),
    ...body);
}

$('run-eval').addEventListener('click', async () => {
  const button = $('run-eval');
  button.disabled = true;
  button.classList.add('loading');
  button.textContent = 'Running eval…';
  $('eval-error').textContent = '';
  $('eval-status').textContent = 'This can take up to a minute.';
  $('eval-scores').hidden = true;
  $('eval-cases').hidden = true;
  try {
    const result = await postJson('/api/eval', {});
    const scores = factList('scores', [
      ['Precision', formatPercent(result.precision)],
      ['Recall', formatPercent(result.recall)],
      ['F1', formatPercent(result.f1)],
    ]);
    scores.id = 'eval-scores';
    $('eval-scores').replaceWith(scores);
    $('eval-cases').replaceChildren(
      el('h3', { textContent: 'Meeting by meeting' }),
      ...result.cases.map(renderEvalCase));
    $('eval-cases').hidden = false;
    const failed = result.cases_failed
      ? ` ${result.cases_failed} of ${result.cases_total} meetings failed to run and are not counted.` : '';
    $('eval-status').textContent = `${result.matched} matched, ${result.missed} missed, ${result.extra} extra. `
      + `This eval cost ${formatCost(result.cost_usd)}.${failed}`;
  } catch (error) {
    $('eval-status').textContent = '';
    $('eval-error').textContent = error.message;
  } finally {
    button.disabled = false;
    button.classList.remove('loading');
    button.textContent = 'Run eval';
  }
});

updateReview();
showIfExtractionIsOff();
