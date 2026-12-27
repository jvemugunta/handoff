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

const plural = (count, noun) => `${count} ${noun}${count === 1 ? '' : 's'}`;

/* Feedback */

let toastTimer;

function toast(message) {
  clearTimeout(toastTimer);
  $('toast').textContent = message;
  $('toast').classList.add('visible');
  toastTimer = setTimeout(() => $('toast').classList.remove('visible'), 3000);
}

/* Navigation */

let currentScreen = 'capture';

function showScreen(name) {
  currentScreen = name;
  if (name === 'capture') showIfExtractionIsOff();
  if (name === 'ledger') openLedger();
  if (name === 'stats') openStats();
  for (const screen of ['capture', 'review', 'ledger', 'stats']) $(`screen-${screen}`).hidden = screen !== name;
  for (const tab of document.querySelectorAll('.tab')) {
    if (tab.dataset.screen === name) tab.setAttribute('aria-current', 'page');
    else tab.removeAttribute('aria-current');
  }
  updateNavigation();
  window.scrollTo(0, 0);
  $(`screen-${name}`).querySelector('h1').focus({ preventScroll: true });
}

for (const tab of document.querySelectorAll('.tab[data-screen]')) {
  tab.addEventListener('click', () => showScreen(tab.dataset.screen));
}
for (const step of document.querySelectorAll('.step')) {
  step.addEventListener('click', () => showScreen(step.dataset.screen));
}
$('back-to-capture').addEventListener('click', () => showScreen('capture'));

function setBadge(id, count, description) {
  $(id).hidden = !count;
  $(id).replaceChildren(String(count), el('span', { className: 'visually-hidden', textContent: ` ${description}` }));
}

// Count badges and the Capture, Review, Track steps, all worked out from real data
function updateNavigation() {
  const ledger = readLedger();
  const pending = pendingItems().length;
  setBadge('badge-review', pending, 'to review');
  setBadge('badge-ledger', ledger.filter((item) => item.group === 'overdue').length, 'overdue');

  const steps = {
    capture: { available: true, complete: Boolean(review.meeting) },
    review: { available: Boolean(review.meeting), complete: review.added > 0 && !pending },
    ledger: { available: ledger.length > 0, complete: false },
  };
  $('steps').hidden = currentScreen === 'stats';
  for (const step of document.querySelectorAll('.step')) {
    const { available, complete } = steps[step.dataset.screen];
    const current = step.dataset.screen === currentScreen;
    step.disabled = !available && !current;
    step.classList.toggle('complete', complete && !current);
    step.querySelector('.step-state').textContent = complete && !current ? ' (completed)' : '';
    if (current) step.setAttribute('aria-current', 'step');
    else step.removeAttribute('aria-current');
  }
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

const SLOW_REQUEST_MS = 8000;
let slowRequestTimer;

function setLoading(loading) {
  $('capture-fields').disabled = loading;
  $('extract').classList.toggle('loading', loading);
  $('extract-label').textContent = loading ? 'Extracting commitments...' : 'Extract commitments';
  $('capture-status').textContent = loading ? 'Identifying actions, owners and deadlines from your meeting notes.' : '';
  clearTimeout(slowRequestTimer);
  if (loading) {
    slowRequestTimer = setTimeout(() => {
      $('capture-status').textContent = 'Still processing your notes. Longer transcripts may take a little more time.';
    }, SLOW_REQUEST_MS);
  }
}

function showCaptureError(message, canRetry = false) {
  $('capture-error').textContent = message;
  $('retry').hidden = !canRetry;
}

$('retry').addEventListener('click', () => $('capture-form').requestSubmit());

function updateWordCount() {
  const notes = $('notes').value;
  const words = notes.trim() ? notes.trim().split(/\s+/).length : 0;
  $('word-count').textContent = `${words.toLocaleString()} ${words === 1 ? 'word' : 'words'}, `
    + `${notes.length.toLocaleString()} of ${$('notes').maxLength.toLocaleString()} characters`;
}

$('notes').addEventListener('input', updateWordCount);

$('file').addEventListener('change', async (event) => {
  const file = event.target.files[0];
  $('file-name').textContent = '';
  if (!file) return;
  showCaptureError('');
  if (!/\.(txt|md)$/i.test(file.name)) {
    showCaptureError('Only .txt and .md files are supported.');
    event.target.value = '';
    return;
  }
  try {
    $('notes').value = await file.text();
    // The notes are no longer the sample's, so its title shouldn't label them
    if (activeSample && $('title').value === activeSample.title) $('title').value = '';
    setActiveSample(null);
    updateWordCount();
    $('file-name').textContent = file.name;
    toast('File uploaded.');
  } catch {
    showCaptureError('That file could not be read.');
  }
});

/* Sample meetings (defined in samples.js) */

let activeSample = null;

function icon(id) {
  const svgNamespace = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNamespace, 'svg');
  const use = document.createElementNS(svgNamespace, 'use');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('aria-hidden', 'true');
  use.setAttribute('href', `#${id}`);
  svg.append(use);
  return svg;
}

function fillCapture({ title, date, notes }) {
  $('title').value = title;
  $('date').value = date;
  $('notes').value = notes;
  $('file').value = '';
  $('file-name').textContent = '';
  showCaptureError('');
  updateWordCount();
}

// True when the form holds anything other than the untouched sample, or an empty form
function hasUserInput() {
  const untouched = activeSample || { title: '', date: $('date').defaultValue, notes: '' };
  return ['title', 'date', 'notes'].some((id) => $(id).value.trim() !== untouched[id]);
}

function setActiveSample(sample) {
  activeSample = sample;
  for (const card of $('sample-cards').children) {
    card.setAttribute('aria-pressed', String(card.dataset.sample === sample?.id));
  }
  $('sample-message').textContent = sample ? 'Sample loaded. Select Extract commitments to see the results.' : '';
  $('clear-sample').hidden = !sample;
  $('samples').classList.toggle('collapsed', Boolean(sample)); // only has an effect on phones
}

function loadSample(sample) {
  if (hasUserInput() && !confirm('Replace the meeting details you entered with this sample?')) return;
  const values = { ...sample, date: todayIso() };
  fillCapture(values);
  setActiveSample(values);
  const smooth = !matchMedia('(prefers-reduced-motion: reduce)').matches;
  $('extract').scrollIntoView({ block: 'nearest', behavior: smooth ? 'smooth' : 'auto' });
}

function clearSample() {
  if (hasUserInput() && !confirm('You changed this sample. Clear it and lose your changes?')) return;
  fillCapture({ title: '', date: todayIso(), notes: '' });
  setActiveSample(null);
  $('title').focus();
}

$('sample-cards').append(...SAMPLE_MEETINGS.map((sample) => {
  const card = el('button', { type: 'button', className: 'sample-card' },
    el('span', { className: 'icon-tile' }, icon(sample.icon)),
    el('span', {},
      el('span', { className: 'sample-title', textContent: sample.card }),
      el('span', { className: 'sample-description', textContent: sample.description })),
    icon('icon-check'));
  card.dataset.sample = sample.id;
  card.setAttribute('aria-pressed', 'false');
  card.addEventListener('click', () => loadSample(sample));
  return card;
}));

$('clear-sample').addEventListener('click', clearSample);
$('change-sample').addEventListener('click', () => {
  $('samples').classList.remove('collapsed');
  $('sample-cards').querySelector('button').focus();
});
$('capture-form').addEventListener('reset', () => {
  setActiveSample(null);
  $('file-name').textContent = '';
  setTimeout(updateWordCount); // the fields are cleared after this event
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
  showCaptureError('');
  if (!title || !date || !notes) {
    showCaptureError('Add a meeting title, date and some notes first.');
    return;
  }
  const unsaved = review.items.filter((item) => item.state !== 'dismissed').length;
  if (unsaved && !confirm(`${plural(unsaved, 'commitment')} from ${review.meeting.title} ${unsaved === 1 ? 'is' : 'are'} not in the ledger yet. Replace with this meeting?`)) return;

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
    // With nothing found, keep the notes so they can be edited and tried again
    if (result.commitments.length) $('capture-form').reset();
    showScreen('review');
  } catch (error) {
    showCaptureError(error.message, true);
  } finally {
    setLoading(false);
  }
});

/* Review */

const review = { meeting: null, items: [], added: 0 };

const ISSUE_BADGES = {
  missing_text: ['Missing description', 'warning', 'icon-alert'],
  missing_owner: ['Missing owner', 'warning', 'icon-alert'],
  missing_due_date: ['Missing due date', 'warning', 'icon-alert'],
  low_confidence: ['Needs human review', 'warning', 'icon-alert'],
  overdue: ['Overdue', 'danger', 'icon-clock'],
};

const inState = (state) => review.items.filter((item) => item.state === state);
const attentionItems = () => inState('pending').filter(needsReview);
const readyItems = () => inState('pending').filter((item) => !needsReview(item));
const pendingItems = () => [...attentionItems(), ...readyItems()]; // in the order shown

function startReview(meeting, commitments) {
  review.meeting = meeting;
  review.added = 0;
  review.items = commitments.map((commitment) => {
    const { text, owner, due_date, priority, confidence, source_quote } = commitment;
    const item = {
      id: newId(),
      text,
      owner: cleanOwner(owner),
      due_date: isValidDate(due_date) ? due_date : null,
      priority,
      confidence,
      source_quote,
      state: 'pending',
      acknowledged: false,
      confirmed_at: null,
      original: { text, owner, due_date, priority, confidence }, // never changed after this
    };
    return { ...item, issues_found: validateCommitment(item, todayIso()) };
  });
  $('review-error').textContent = '';
  saveReview();
  renderReview();

  const attention = attentionItems().length;
  $('review-notice').textContent = review.items.length
    ? `${plural(review.items.length, 'commitment')} identified. `
      + (attention ? `${attention} ${attention === 1 ? 'needs' : 'need'} your attention.` : 'All are ready to confirm.')
    : '';
}

// Compares final values, so an edit that is later reversed doesn't count
function isHumanEdited(item) {
  return item.text !== item.original.text
    || item.owner !== cleanOwner(item.original.owner)
    || item.due_date !== (isValidDate(item.original.due_date) ? item.original.due_date : null)
    || item.priority !== item.original.priority;
}

// The draft lets a review survive a refresh. The review records feed Human Review
// Insights: one per commitment, updated in place, so nothing is counted twice.
function saveReview() {
  try {
    store.write('draft', { ...review, items: review.items.map(({ form, ...item }) => item) });
    const records = new Map(store.read('reviews').map((record) => [record.id, record]));
    for (const item of review.items) {
      records.set(item.id, {
        id: item.id,
        meeting_id: review.meeting.id,
        needed_review: item.issues_found.some((issue) => issue !== 'overdue'),
        edited: isHumanEdited(item),
        state: item.state,
      });
    }
    store.write('reviews', [...records.values()]);
  } catch {
    $('review-error').textContent = 'This browser is blocking storage or it is full, so this review will be lost if you refresh.';
  }
}

function restoreDraft() {
  const draft = store.read('draft');
  if (!draft.meeting || !Array.isArray(draft.items)) return;
  const inLedger = new Set(store.read('commitments').map((commitment) => commitment.id));
  review.meeting = draft.meeting;
  review.items = draft.items.filter((item) => !inLedger.has(item.id));
  review.added = draft.added + draft.items.length - review.items.length;
  review.items.forEach(revokeIfInvalid);
}

// Returns true when a confirmation no longer holds and had to be removed
function revokeIfInvalid(item) {
  if (item.state !== 'confirmed' || canBeConfirmed(item, item.acknowledged)) return false;
  Object.assign(item, { state: 'pending', acknowledged: false, confirmed_at: null });
  return true;
}

function renderReview() {
  const groups = [
    ['Needs Attention', attentionItems()],
    ['Ready to Confirm', readyItems()],
    ['Confirmed', inState('confirmed')],
    ['Dismissed', inState('dismissed')],
  ];
  $('cards').replaceChildren(...groups.filter(([, items]) => items.length).map(([title, items]) =>
    el('section', { className: 'group' },
      el('h2', { textContent: `${title} (${items.length})` }),
      el('ul', { className: 'cards' }, ...items.map(renderCard)))));
  updateReview();
}

function updateReview() {
  const attention = attentionItems().length;
  const ready = readyItems().length;
  const confirmed = inState('confirmed').length;
  const total = review.items.length + review.added;

  let summary = 'Nothing to review yet. Capture a meeting first.';
  if (review.meeting) {
    summary = total ? `From ${review.meeting.title}` : 'No actionable commitments were identified in these notes.';
  }
  $('review-summary').textContent = summary;
  $('back-to-capture').hidden = total > 0;
  $('back-to-capture').textContent = review.meeting ? 'Back to your notes' : 'Go to Capture';
  $('confidence-help').hidden = !review.items.length;

  $('review-counts').hidden = !total;
  $('review-counts').replaceChildren(...factList('', [
    ['Total extracted', total],
    ['Needs attention', attention],
    ['Ready to confirm', ready],
    ['Confirmed', confirmed + review.added],
  ]).children);

  const editingConfirmed = inState('confirmed').some((item) => item.form);
  $('review-actions').hidden = !total;
  $('add').disabled = !confirmed || editingConfirmed;
  $('add').textContent = confirmed ? `Add ${plural(confirmed, 'confirmed commitment')} to ledger` : 'Add to ledger';

  const messages = [];
  if (editingConfirmed) messages.push('Save or cancel your edit first.');
  if (attention) messages.push(`${plural(attention, 'commitment')} still ${attention === 1 ? 'needs' : 'need'} attention.`);
  if (ready) messages.push(`${ready} ready to confirm.`);
  if (!attention && !ready && !confirmed) messages.push(`Review complete. ${review.added} added to the ledger.`);
  $('review-status').textContent = messages.join(' ');
  updateNavigation();
}

// Applies a change, then moves focus: to the same card, or to the next one waiting
function changeItem(item, changes, { message, moveOn = false } = {}) {
  const position = pendingItems().indexOf(item);
  Object.assign(item, changes);
  $('review-notice').textContent = '';
  $('review-error').textContent = '';
  saveReview();
  renderReview();
  const waiting = pendingItems();
  const target = moveOn && position >= 0 ? waiting[Math.min(position, waiting.length - 1)] : item;
  const card = target && document.querySelector(`[data-item="${target.id}"]`);
  const focusable = card
    ? card.querySelector('[aria-invalid="true"]') || card.querySelector('textarea, button')
    : $('add');
  focusable.focus();
  if (message) toast(message);
}

function renderCard(item) {
  const card = el('li', { className: `card ${item.state}` });
  card.dataset.item = item.id;
  card.append(...(item.form ? editView(item) : readView(item)));
  return card;
}

function badge(label, tone, iconId) {
  return el('span', { className: `badge ${tone}` }, icon(iconId), label);
}

function cardBadges(item) {
  if (item.state === 'dismissed') return [badge('Dismissed', 'neutral', 'icon-close')];
  const issues = validateCommitment(item, todayIso());
  const badges = issues
    .filter((issue) => !(item.state === 'confirmed' && issue === 'low_confidence')) // a person has checked it
    .map((issue) => badge(...ISSUE_BADGES[issue]));
  if (item.state === 'confirmed') badges.unshift(badge('Human verified', 'success', 'icon-check'));
  else if (!needsReview(item)) badges.unshift(badge('Ready to confirm', 'success', 'icon-check'));
  return badges;
}

function actionButton(label, onClick, extraClass = '') {
  const button = el('button', { type: 'button', className: `secondary ${extraClass}`, textContent: label });
  button.addEventListener('click', onClick);
  return button;
}

function sourceQuote(item) {
  return item.source_quote
    ? [el('figure', { className: 'source' },
      el('figcaption', { textContent: 'Source from meeting notes' }),
      el('blockquote', { textContent: item.source_quote }))]
    : [];
}

const formatConfidence = (value) => (Number.isFinite(value) ? `${value}%` : 'Unknown');
const capitalize = (word) => word[0].toUpperCase() + word.slice(1);

function readView(item) {
  const openForm = () => changeItem(item, {
    form: {
      resolving: item.state === 'pending' && needsReview(item),
      text: item.text,
      owner: item.owner || '',
      due_date: item.due_date || '',
      priority: item.priority,
      acknowledged: false,
    },
  });
  const dismiss = actionButton('Dismiss', () =>
    changeItem(item, { state: 'dismissed' }, { message: 'Commitment dismissed.', moveOn: true }));
  const edit = actionButton('Edit', openForm);
  // Undo keeps corrections, but a low-confidence item must be acknowledged again
  const undo = actionButton('Undo', () =>
    changeItem(item, { state: 'pending', acknowledged: false, confirmed_at: null }));

  let actions;
  if (item.state === 'confirmed') actions = [undo, edit];
  else if (item.state === 'dismissed') actions = [undo];
  else if (needsReview(item)) actions = [actionButton('Resolve & Confirm', openForm, 'confirm'), dismiss];
  else {
    const confirmItem = () => changeItem(item, { state: 'confirmed', confirmed_at: new Date().toISOString() },
      { message: 'Commitment confirmed.', moveOn: true });
    actions = [actionButton('Confirm', confirmItem, 'confirm'), edit, dismiss];
  }

  return [
    el('div', { className: 'badges' }, ...cardBadges(item)),
    el('h3', { className: 'card-text', textContent: item.text }),
    factList('facts', [
      ['Owner', item.owner || 'Unassigned'],
      ['Due date', formatDate(item.due_date)],
      ['Priority', capitalize(item.priority)],
      ['AI confidence', formatConfidence(item.confidence)],
    ]),
    ...sourceQuote(item),
    el('div', { className: 'card-actions' }, ...actions),
  ];
}

// Resolving confirms the item on save, so everything must be complete first.
// A plain edit can be saved incomplete, which sends the item back to Needs Attention.
function editView(item) {
  const { form } = item;
  const fieldId = (name) => `${item.id}-${name}`;
  const errors = {};

  function field(key, label, input) {
    const isCheckbox = input.type === 'checkbox';
    input.id = fieldId(key);
    if (isCheckbox) input.checked = form[key];
    else input.value = form[key];
    errors[key] = el('p', { id: fieldId(`${key}-error`), className: 'field-error' });
    errors[key].setAttribute('aria-live', 'polite');
    input.setAttribute('aria-describedby', errors[key].id);
    input.addEventListener('input', () => {
      form[key] = isCheckbox ? input.checked : input.value;
      check();
    });
    const labelNode = el('label', { htmlFor: input.id, textContent: label });
    return isCheckbox
      ? el('div', { className: 'field' }, el('div', { className: 'checkbox' }, input, labelNode), errors[key])
      : el('div', { className: 'field' }, labelNode, input, errors[key]);
  }

  const edited = () => ({
    ...item,
    text: form.text.trim(),
    owner: cleanOwner(form.owner),
    due_date: form.due_date || null,
    priority: form.priority,
  });
  const needsAcknowledgement = form.resolving && isLowConfidence(item);

  const inputs = {
    text: el('textarea', { rows: 2, required: true }),
    owner: el('input', { type: 'text', autocomplete: 'off', required: form.resolving }),
    due_date: el('input', { type: 'date', required: form.resolving }),
    priority: el('select', {}, ...['high', 'medium', 'low'].map((value) =>
      el('option', { value, textContent: capitalize(value) }))),
    acknowledged: el('input', { type: 'checkbox', required: true }),
  };
  const save = el('button', {
    type: 'submit', className: 'secondary confirm', textContent: form.resolving ? 'Save & Confirm' : 'Save',
  });
  const hint = el('p', { className: 'status' });

  function check() {
    const candidate = edited();
    const issues = validateCommitment(candidate, todayIso());
    const messages = {
      text: issues.includes('missing_text') && 'Please enter a commitment description.',
      owner: issues.includes('missing_owner') && 'Please assign an owner.',
      due_date: (issues.includes('missing_due_date') && 'Please select a due date.')
        || (issues.includes('overdue') && 'This date is in the past. You can still save it.'),
      acknowledged: needsAcknowledgement && !form.acknowledged && 'Please review and acknowledge this commitment.',
    };
    for (const [key, message] of Object.entries(messages)) {
      if (!errors[key]) continue;
      if (errors[key].textContent !== (message || '')) errors[key].textContent = message || '';
      inputs[key].setAttribute('aria-invalid', String(Boolean(message) && !(key === 'due_date' && issues.includes('overdue'))));
    }
    save.disabled = form.resolving
      ? !canBeConfirmed(candidate, form.acknowledged)
      : issues.includes('missing_text');
    hint.textContent = !form.resolving && !save.disabled && isMissingDetails(candidate)
      ? 'You can save this, but it will need attention again before it can be confirmed.' : '';
  }

  const node = el('form', { className: 'edit-form', noValidate: true },
    ...sourceQuote(item),
    field('text', 'Commitment description', inputs.text),
    el('div', { className: 'edit-row' },
      field('owner', 'Owner', inputs.owner),
      field('due_date', 'Due date', inputs.due_date),
      field('priority', 'Priority', inputs.priority)),
    ...(needsAcknowledgement ? [field('acknowledged',
      'I have reviewed this commitment against the original meeting notes and confirm it is accurate.',
      inputs.acknowledged)] : []),
    hint,
    el('div', { className: 'card-actions' }, save, actionButton('Cancel', () => changeItem(item, { form: null }))));

  node.addEventListener('submit', (event) => {
    event.preventDefault();
    if (save.disabled) return;
    const { text, owner, due_date, priority } = edited();
    const changes = { text, owner, due_date, priority, form: null };
    if (form.resolving) {
      Object.assign(changes, { state: 'confirmed', acknowledged: form.acknowledged, confirmed_at: new Date().toISOString() });
      const message = isHumanEdited({ ...item, ...changes }) ? 'Commitment corrected and confirmed.' : 'Commitment confirmed.';
      changeItem(item, changes, { message, moveOn: true });
      return;
    }
    const revoked = revokeIfInvalid(Object.assign(item, changes));
    changeItem(item, {}, { message: revoked ? 'Confirmation removed. This commitment needs attention.' : 'Commitment corrected.' });
  });
  check();
  return [node];
}

function toLedgerRecord(item) {
  return {
    id: item.id,
    meeting_id: review.meeting.id,
    text: item.text,
    owner: item.owner,
    due_date: item.due_date,
    priority: item.priority,
    confidence: item.confidence,
    status: 'open',
    created_at: new Date().toISOString(),
    done_at: null,
    original_text: item.original.text,
    original_owner: item.original.owner,
    original_due_date: item.original.due_date,
    original_priority: item.original.priority,
    original_confidence: item.original.confidence,
    human_verified: true,
    human_edited: isHumanEdited(item),
    confirmed_at: item.confirmed_at,
    validation_issues: item.issues_found,
  };
}

// The disabled button is only a hint. This is where the rules are enforced.
function addConfirmedToLedger() {
  review.items.forEach(revokeIfInvalid);
  const confirmed = inState('confirmed');
  const inLedger = new Set(store.read('commitments').map((commitment) => commitment.id));
  $('review-error').textContent = '';
  try {
    store.append('commitments', confirmed.filter((item) => !inLedger.has(item.id)).map(toLedgerRecord));
  } catch {
    $('review-error').textContent = 'Could not save. This browser is blocking storage or it is full.';
    return;
  }
  saveReview();
  review.added += confirmed.length;
  review.items = review.items.filter((item) => item.state !== 'confirmed');
  $('review-notice').textContent = '';
  saveReview();
  renderReview();
  if (confirmed.length) toast(`${plural(confirmed.length, 'commitment')} added to ledger.`);
}

$('add').addEventListener('click', addConfirmedToLedger);

/* Ledger */

const GROUPS = [['overdue', 'Overdue'], ['open', 'Open'], ['done', 'Completed']];

// Overdue is worked out from the due date, never stored, so it can't go stale
function ledgerStatus(commitment) {
  if (commitment.status === 'done') return 'done';
  return commitment.due_date && commitment.due_date < todayIso() ? 'overdue' : 'open';
}

// Unfinished items nobody can be held to yet. These are also counted as open or overdue.
function needsAttention(item) {
  return item.group !== 'done' && (!item.owner || !item.due_date);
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
  $('ledger-error').textContent = '';
  renderLedger();
}

function renderLedger() {
  const items = readLedger();
  renderOwnerFilter(items);
  const count = (test) => items.filter(test).length;
  $('count-open').textContent = count((item) => item.group === 'open');
  $('count-overdue').textContent = count((item) => item.group === 'overdue');
  $('count-attention').textContent = count(needsAttention);
  $('count-completed').textContent = count((item) => item.group === 'done');
  $('ledger-empty').hidden = items.length > 0;
  $('ledger-overview').hidden = !items.length;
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
  updateNavigation();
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
  try {
    store.write('commitments', store.read('commitments').map((commitment) => (commitment.id === item.id
      ? { ...commitment, status: done ? 'done' : 'open', done_at: done ? new Date().toISOString() : null }
      : commitment)));
    toast(done ? 'Commitment completed.' : 'Commitment reopened.');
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
  try {
    store.write('commitments', store.read('commitments').filter((commitment) => commitment.id !== item.id));
    toast('Commitment deleted.');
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
  $('ledger-error').textContent = '';
  try {
    await copyText(lines.join('\n'));
    toast(`Copied ${plural(lines.length, 'open item')}.`);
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
  const total = (key) => runs.reduce((sum, run) => sum + run[key], 0);
  $('run-totals').replaceChildren(...factList('', [
    ['Total extractions', runs.length],
    ['Average latency', runs.length ? `${(total('latency_ms') / runs.length / 1000).toFixed(1)} s` : '—'],
    ['Average estimated cost', runs.length ? formatCost(total('cost_usd') / runs.length) : '—'],
    ['Total estimated cost', runs.length ? formatCost(total('cost_usd')) : '—'],
  ]).children);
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

function renderInsights() {
  const records = store.read('reviews');
  const count = (test) => records.filter(test).length;
  const confirmed = count((record) => record.state === 'confirmed');
  const corrected = count((record) => record.state === 'confirmed' && record.edited);
  $('insights').replaceChildren(...factList('', [
    ['Commitments extracted', records.length],
    ['Required human review', count((record) => record.needed_review)],
    ['Corrected by users', corrected],
    ['Dismissed', count((record) => record.state === 'dismissed')],
    ['Human correction rate', confirmed ? formatPercent(corrected / confirmed) : '—'],
  ]).children);
}

function openStats() {
  renderRuns();
  renderInsights();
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
    el('p', { className: 'eval-notes', textContent: evalCase.notes }),
    ...body);
}

function showScores(result) {
  const score = (key) => (result ? formatPercent(result[key]) : '—');
  $('eval-scores').replaceChildren(...factList('', [
    ['Precision', score('precision')],
    ['Recall', score('recall')],
    ['F1', score('f1')],
  ]).children);
}

$('run-eval').addEventListener('click', async () => {
  const button = $('run-eval');
  button.disabled = true;
  button.classList.add('loading');
  button.textContent = 'Running eval…';
  $('eval-error').textContent = '';
  $('eval-status').textContent = 'This can take up to a minute.';
  showScores(null);
  $('eval-cases').hidden = true;
  try {
    const result = await postJson('/api/eval', {});
    showScores(result);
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

showScores(null);
restoreDraft();
renderReview();
updateWordCount();
showIfExtractionIsOff();
