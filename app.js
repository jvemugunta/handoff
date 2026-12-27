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

const plural = (count, noun) => `${count} ${noun}${count === 1 ? '' : noun.endsWith('ch') ? 'es' : 's'}`;

/* Feedback */

let toastTimer;

function toast(message, onUndo) {
  const hide = () => $('toast').classList.remove('visible');
  clearTimeout(toastTimer);
  $('toast').replaceChildren(message);
  if (onUndo) {
    const undo = el('button', { type: 'button', textContent: 'Undo' });
    undo.addEventListener('click', () => {
      hide();
      onUndo();
    });
    $('toast').append(undo);
  }
  $('toast').classList.add('visible');
  toastTimer = setTimeout(hide, onUndo ? 7000 : 3000);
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
  const items = readLedger();
  const pending = pendingItems().length + pendingInsights().length;
  setBadge('badge-review', pending, 'to review');
  setBadge('badge-ledger', items.filter((item) => item.status === 'overdue').length, 'overdue');

  const steps = {
    capture: { available: true, complete: Boolean(review.meeting) },
    review: { available: Boolean(review.meeting), complete: review.added > 0 && !pending },
    ledger: { available: items.length > 0, complete: false },
  };
  renderDemoBar();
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

// The second half of the wait, when the notes are compared with the ledger
function setComparing() {
  clearTimeout(slowRequestTimer);
  $('extract-label').textContent = 'Comparing with your ledger...';
  $('capture-status').textContent = 'Checking whether these notes update commitments you already track.';
}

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

$('sample-cards').append(...[...SAMPLE_MEETINGS, DEMO_CARD].map((sample) => {
  const card = el('button', { type: 'button', className: 'sample-card' },
    el('span', { className: 'icon-tile' }, icon(sample.icon)),
    el('span', {},
      el('span', { className: 'sample-title', textContent: sample.card }),
      el('span', { className: 'sample-description', textContent: sample.description })),
    icon('icon-check'));
  card.dataset.sample = sample.id;
  card.setAttribute('aria-pressed', 'false');
  card.addEventListener('click', () => (sample === DEMO_CARD ? loadDemo() : loadSample(sample)));
  return card;
}));

/* Cross-Meeting Demo: tracks which of the three meetings is next */

function readDemo() {
  const demo = store.read('demo');
  return demo.id ? demo : null;
}

function loadDemo() {
  let demo = readDemo();
  if (demo?.done >= 3) {
    if (!resetDemo()) return;
    demo = null;
  } else if (hasUserInput() && !confirm('Replace the meeting details you entered with the demo?')) return;
  if (!demo?.done) demo = { id: demo?.id || newId(), start: todayIso(), done: 0 };
  try {
    store.write('demo', demo);
  } catch {
    showCaptureError('The demo needs browser storage, which is blocked or full.');
    return;
  }
  const values = { id: DEMO_CARD.id, demo_id: demo.id, ...demoMeetings(demo.start)[demo.done] };
  if (currentScreen !== 'capture') showScreen('capture');
  fillCapture(values);
  setActiveSample(values);
  $('sample-message').textContent = `Demo meeting ${demo.done + 1} of 3 loaded. Select Extract commitments.`;
  $('extract').scrollIntoView({ block: 'nearest' });
}

// Removes only what this demo created. Usage records stay, because the cost was real.
function resetDemo() {
  const demo = readDemo();
  if (!demo) return false;
  const isDemo = (record) => record?.demo_id === demo.id;
  const commitments = store.read('commitments');
  const count = commitments.filter(isDemo).length;
  if (!confirm(`Reset the demo? This removes ${plural(count, 'demo commitment')} and any demo suggestions. Your own commitments are not touched.`)) return false;
  const meetings = new Set(store.read('meetings').filter(isDemo).map((meeting) => meeting.id));
  try {
    store.write('commitments', commitments.filter((record) => !isDemo(record)));
    for (const name of ['reviews', 'matches']) store.write(name, store.read(name).filter((record) => !meetings.has(record.meeting_id)));
    if (isDemo(review.meeting)) {
      Object.assign(review, { meeting: null, items: [], insights: [], added: 0 });
      store.write('draft', []);
    }
    store.write('demo', []);
  } catch {
    toast('Could not reset the demo. This browser is blocking storage.');
    return false;
  }
  if (activeSample?.demo_id) $('capture-form').reset();
  $('review-notice').textContent = '';
  renderReview();
  if (currentScreen === 'ledger') renderLedger();
  toast('Demo reset.');
  return true;
}

function renderDemoBar() {
  const demo = readDemo();
  const isDemoReview = Boolean(demo) && review.meeting?.demo_id === demo.id;
  const isShown = demo?.done > 0 && (currentScreen === 'ledger' || (currentScreen === 'review' && isDemoReview));
  $('demo-bar').hidden = !isShown;
  if (!isShown) return;
  const unfinished = isDemoReview && unsavedCount() > 0;
  $('demo-title').textContent = demo.done < 3
    ? `Cross-Meeting Demo: meeting ${demo.done} of 3 processed`
    : 'Cross-Meeting Demo: all 3 meetings processed';
  let hint = 'Open a commitment in the ledger to see its history.';
  if (unfinished) hint = `Finish this review and add confirmed items to the ledger${demo.done < 3 ? ' to load the next meeting' : ''}.`;
  else if (demo.done < 3) hint = `Next: ${demoMeetings(demo.start)[demo.done].title}`;
  $('demo-hint').textContent = hint;
  $('demo-next').hidden = unfinished || demo.done >= 3;
  $('demo-ledger').hidden = unfinished || demo.done < 3 || currentScreen === 'ledger';
}

$('demo-next').addEventListener('click', loadDemo);
$('demo-ledger').addEventListener('click', () => showScreen('ledger'));
$('demo-reset').addEventListener('click', resetDemo);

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

async function postJson(url, body, timeoutMs) {
  let response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      ...(timeoutMs ? { signal: AbortSignal.timeout(timeoutMs) } : {}),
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

function toRun(meeting, type, result) {
  return {
    id: newId(),
    meeting_id: meeting.id,
    type,
    model: result.model,
    input_tokens: result.usage.input_tokens,
    output_tokens: result.usage.output_tokens,
    cost_usd: result.cost_usd,
    latency_ms: result.latency_ms,
    created_at: new Date().toISOString(),
  };
}

const COMPARE_TIMEOUT_MS = 60000;

// Looks for ledger commitments these notes repeat or update. This only adds suggestions to
// the review. If the AI comparison fails, the extraction is kept and close wording is offered.
async function compareWithLedger(notes, meeting) {
  const candidates = findCandidates({
    notes, items: review.items, records: store.read('commitments'), meetings: store.read('meetings'), meeting,
  });
  if (!candidates.length) return;
  setComparing();
  const meetingDates = new Map(store.read('meetings').map(({ id, date }) => [id, date]));
  let matches;
  let run;
  try {
    const result = await postJson('/api/reconcile', {
      notes,
      meeting_date: meeting.date,
      commitments: review.items.map(({ text, owner, due_date, priority, source_quote }) => ({ text, owner, due_date, priority, source_quote })),
      candidates: candidates.map(({ record: { id, text, owner, due_date, priority, status, blocker, meeting_id } }) => ({
        id, text, owner, due_date, priority, status, blocker: blocker?.reason || null, meeting_date: meetingDates.get(meeting_id) || null,
      })),
    }, COMPARE_TIMEOUT_MS);
    matches = result.matches;
    run = toRun(meeting, 'reconciliation', result);
  } catch {
    matches = fallbackMatches(review.items, candidates);
    review.compare_failed = true;
    // No usage came back, so none is recorded
    run = toRun(meeting, 'reconciliation', { model: null, usage: { input_tokens: null, output_tokens: null }, cost_usd: null, latency_ms: null });
    run.fallback = true;
  }
  addInsights(matches, candidates.map(({ record }) => record));
  Object.assign(run, { candidates: candidates.length, matches: matches.length });
  try {
    store.append('runs', [run]);
  } catch {
    // saveReview has already reported that storage isn't working
  }
  renderReview();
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
  const unsaved = unsavedCount();
  if (unsaved && !confirm(`${plural(unsaved, 'item')} from ${review.meeting.title} ${unsaved === 1 ? 'is' : 'are'} not finished yet. Replace with this meeting?`)) return;

  const demo_id = activeSample?.demo_id || null;
  setLoading(true);
  try {
    const result = await postJson('/api/extract', { notes, meeting_date: date });
    const createdAt = new Date().toISOString();
    const fingerprint = notesFingerprint(notes, date);
    const meeting = { id: newId(), title, date, created_at: createdAt, fingerprint, ...(demo_id && { demo_id }) };
    const isRepeat = store.read('meetings').some((past) => past?.fingerprint === fingerprint && (past.demo_id || null) === demo_id);
    startReview(meeting, result.commitments);
    try {
      store.append('meetings', [meeting]);
      store.append('runs', [toRun(meeting, 'extraction', result)]);
    } catch {
      $('review-error').textContent = 'This browser is blocking storage, so nothing can be saved.';
    }
    await compareWithLedger(notes, meeting);
    showReviewNotice(isRepeat);
    // With nothing found, keep the notes so they can be edited and tried again
    if (review.items.length || review.insights.length) {
      const demo = readDemo();
      if (demo_id && demo?.id === demo_id) store.write('demo', { ...demo, done: demo.done + 1 });
      $('capture-form').reset();
    }
    showScreen('review');
  } catch (error) {
    showCaptureError(error.message, true);
  } finally {
    setLoading(false);
  }
});

/* Review */

// Items matched by a pending suggestion are 'held', so they appear in one place only.
// They become 'linked' when the suggestion is approved.
const review = { meeting: null, items: [], insights: [], added: 0, compare_failed: false };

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
const pendingInsights = () => review.insights.filter((insight) => insight.state === 'pending');
const unsavedCount = () => pendingInsights().length + ['pending', 'confirmed'].flatMap(inState).length;
const pendingItems = () => [...attentionItems(), ...readyItems()]; // in the order shown

function startReview(meeting, commitments) {
  review.meeting = meeting;
  review.added = 0;
  review.insights = [];
  review.compare_failed = false;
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
}

function showReviewNotice(isRepeat) {
  const attention = attentionItems().length;
  const suggestions = pendingInsights().length;
  const parts = [];
  if (isRepeat) parts.push('These notes match a meeting you already processed.');
  if (review.items.length) parts.push(`${plural(review.items.length, 'commitment')} identified.`);
  if (suggestions) parts.push(`${suggestions} may already be in your ledger.`);
  if (attention) parts.push(`${attention} ${attention === 1 ? 'needs' : 'need'} your attention.`);
  else if (review.items.length && !suggestions) parts.push('All are ready to confirm.');
  $('review-notice').textContent = parts.join(' ');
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
    const withoutForms = (entries) => entries.map(({ form, ...entry }) => entry);
    store.write('draft', { ...review, items: withoutForms(review.items), insights: withoutForms(review.insights) });
    const matches = new Map(store.read('matches').map((record) => [record.id, record]));
    for (const { id, relationship, state, fallback } of review.insights) {
      matches.set(id, { id, meeting_id: review.meeting.id, relationship, state, fallback });
    }
    store.write('matches', [...matches.values()]);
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
  review.compare_failed = draft.compare_failed === true;
  review.insights = Array.isArray(draft.insights) ? draft.insights : [];
  // If the page closed between the ledger save and the draft save, the ledger is right
  const applied = new Set(store.read('commitments').flatMap((record) => historyOf(record || {}).map((event) => event.change_id)));
  for (const insight of review.insights) {
    if (insight.state !== 'pending' || !applied.has(insight.id)) continue;
    insight.state = 'approved';
    setItemState(insight, 'linked');
  }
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
    [review.insights.length ? 'New Commitments Ready to Confirm' : 'Ready to Confirm', readyItems()],
    ['Confirmed', inState('confirmed')],
    ['Dismissed', inState('dismissed')],
  ];
  $('cross-meeting').replaceChildren(...renderInsightSection());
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
  const suggestions = pendingInsights().length;
  const hasContent = total > 0 || review.insights.length > 0;

  let summary = 'Nothing to review yet. Capture a meeting first.';
  if (review.meeting) {
    summary = hasContent ? `From ${review.meeting.title}` : 'No actionable commitments were identified in these notes.';
  }
  $('review-summary').textContent = summary;
  $('back-to-capture').hidden = hasContent;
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
  $('review-actions').hidden = !hasContent;
  $('add').disabled = !confirmed || editingConfirmed;
  $('add').textContent = confirmed ? `Add ${plural(confirmed, 'confirmed commitment')} to ledger` : 'Add to ledger';

  const messages = [];
  if (editingConfirmed) messages.push('Save or cancel your edit first.');
  if (suggestions) messages.push(`${plural(suggestions, 'suggestion')} to review.`);
  if (attention) messages.push(`${plural(attention, 'commitment')} still ${attention === 1 ? 'needs' : 'need'} attention.`);
  if (ready) messages.push(`${ready} ready to confirm.`);
  if (!suggestions && !attention && !ready && !confirmed) messages.push(`Review complete. ${review.added} added to the ledger.`);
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

/* Cross-meeting suggestions (matching and history rules are in commitment-intelligence.js) */

const CHANGE_TEXT = {
  owner: { title: 'Ownership change detected', approve: 'Approve reassignment', edit: 'Edit proposed owner', keep: 'Keep existing owner', summary: 'ownership change', field: 'Proposed owner' },
  due_date: { title: 'Deadline change detected', approve: 'Approve deadline change', edit: 'Edit proposed change', keep: 'Keep existing deadline', summary: 'deadline change', field: 'Proposed deadline' },
  priority: { title: 'Priority change detected', approve: 'Approve priority change', edit: 'Edit proposed change', keep: 'Keep existing priority', summary: 'priority change', field: 'Proposed priority' },
  blocker: { title: 'Potential blocker detected', approve: 'Confirm blocker', edit: 'Edit blocker', keep: 'Dismiss suggestion', summary: 'possible blocker', field: 'Blocker' },
  completed: { title: 'Possible completion detected', approve: 'Confirm completion', edit: 'Edit completion date', keep: 'Keep open', summary: 'possible completion', field: 'Reported completion date (optional)' },
};
const DUPLICATE_TEXT = { title: 'Possible duplicate detected', approve: 'Link to existing', keep: 'Dismiss suggestion' };
const SEVERAL_TEXT = { title: 'Several changes detected', approve: 'Approve changes', edit: 'Edit proposed changes', keep: 'Keep existing values' };

const itemFor = (insight) => review.items.find((item) => item.id === insight.item_id);

function setItemState(insight, state) {
  const item = itemFor(insight);
  if (item) item.state = state;
}

function addInsights(matches, records) {
  const byId = new Map(records.map((record) => [record.id, record]));
  review.insights = matches.map((match) => {
    const item = match.new_index === null ? null : review.items[match.new_index];
    if (item) item.state = 'held';
    const isClear = match.relationship !== 'UNCERTAIN';
    return {
      id: newId(),
      item_id: item?.id || null,
      candidate_ids: match.candidate_ids,
      selected_id: isClear ? match.candidate_ids[0] : null, // unclear matches wait for a person to choose
      relationship: match.relationship,
      changes: match.changes,
      confidence: match.confidence,
      explanation: match.explanation,
      uncertainty: match.uncertainty,
      source_quote: match.source_quote,
      snapshots: Object.fromEntries(match.candidate_ids.map((id) => [id, snapshot(byId.get(id))])),
      fallback: review.compare_failed,
      edited: false,
      state: 'pending',
    };
  });
  saveReview();
}

const findRecord = (id) => store.read('commitments').find((record) => record?.id === id);

function updateInsight(insight, changes, { message, notice } = {}) {
  Object.assign(insight, changes);
  $('review-notice').textContent = notice || '';
  $('review-error').textContent = '';
  saveReview();
  renderReview();
  const next = insight.state === 'pending' ? insight : pendingInsights()[0];
  const card = document.querySelector(next ? `[data-insight="${next.id}"]` : '#cards .card');
  (card?.querySelector('input, select, button') || $('add')).focus();
  if (message) toast(message);
}

function rejectInsight(insight) {
  setItemState(insight, 'dismissed');
  updateInsight(insight, { state: 'rejected', form: null }, { message: 'Ledger left unchanged.' });
}

// Not the same work after all: the item goes through the ordinary review
function separateInsight(insight) {
  setItemState(insight, 'pending');
  updateInsight(insight, { state: 'separate', form: null }, { message: 'Moved to the new commitments below.' });
}

function approveInsight(insight) {
  if (insight.state !== 'pending') return;
  const records = store.read('commitments');
  const record = records.find((entry) => entry?.id === insight.selected_id);
  if (!record) {
    updateInsight(insight, {});
    return;
  }
  if (snapshot(record) !== insight.snapshots[record.id]) {
    updateInsight(insight, { snapshots: { ...insight.snapshots, [record.id]: snapshot(record) } }, {
      notice: 'This commitment changed after the suggestion was made. Check the latest values below, then approve again.',
    });
    return;
  }
  const changes = { ...effectiveChanges(record, insight.changes), ...(insight.reopen && { reopened: true }) };
  const updated = applyChanges(record, changes, {
    id: insight.id,
    now: new Date().toISOString(),
    meeting: review.meeting,
    source_quote: insight.source_quote,
    match_confidence: insight.confidence,
    linked_item: Boolean(insight.item_id),
  });
  try {
    if (updated !== record) store.write('commitments', records.map((entry) => (entry === record ? updated : entry)));
  } catch {
    $('review-error').textContent = 'Could not save. Nothing was changed. This browser is blocking storage or it is full.';
    return;
  }
  setItemState(insight, 'linked');
  updateInsight(insight, { state: 'approved', form: null }, {
    message: updated === record ? 'Already recorded. Nothing was added twice.' : 'Ledger updated.',
  });
}

function insightSummary() {
  const { insights } = review;
  const recognised = new Set(insights.filter((insight) => insight.relationship !== 'UNCERTAIN').map((insight) => insight.selected_id)).size;
  const unclear = insights.filter((insight) => insight.relationship === 'UNCERTAIN').length;
  const fresh = review.items.filter((item) => !insights.some((insight) => insight.item_id === item.id)).length + review.added;
  return [
    recognised && `${plural(recognised, 'existing commitment')} recognized`,
    ...Object.entries(CHANGE_TEXT).map(([key, { summary }]) => {
      const count = insights.filter((insight) => insight.relationship !== 'UNCERTAIN' && key in insight.changes).length;
      return count > 0 && plural(count, summary);
    }),
    unclear && `${plural(unclear, 'possible match')} to check`,
    fresh && plural(fresh, 'new commitment'),
  ].filter(Boolean);
}

function renderInsightSection() {
  const failed = review.compare_failed
    ? [el('p', { className: 'notice', textContent: 'The AI comparison did not finish, so your extracted commitments are unchanged. '
      + (review.insights.length ? 'The matches below are based on similar wording only.' : 'No closely worded matches were found either.')
      + ' Completions and blockers may have been missed.' })] : [];
  if (!review.insights.length) return failed;
  const finished = review.insights.filter((insight) => insight.state !== 'pending');
  return [
    ...failed,
    el('section', { className: 'group cross-meeting' },
      el('h2', {}, icon('icon-nodes'), 'Cross-meeting insights'),
      el('ul', { className: 'insight-summary' }, ...insightSummary().map((textContent) => el('li', { textContent }))),
      el('ul', { className: 'cards' }, ...pendingInsights().map(renderInsight)),
      ...(finished.length ? [el('ul', { className: 'insight-done' }, ...finished.map((insight) => el('li', {},
        badge(...{ approved: ['Approved', 'success', 'icon-check'], rejected: ['Not applied', 'neutral', 'icon-close'], separate: ['Kept separate', 'neutral', 'icon-close'] }[insight.state]),
        el('span', { textContent: findRecord(insight.selected_id)?.text || itemFor(insight)?.text || insight.source_quote }))))] : [])),
  ];
}

const isBlockedNow = (record) => Boolean(record.blocker) && record.status !== 'done';
const recordStatus = (record) => STATUS_LABELS[classify(record, todayIso())] + (isBlockedNow(record) ? ', blocked' : '');

function meetingName(record) {
  return store.read('meetings').find((meeting) => meeting?.id === record.meeting_id)?.title || 'Unknown meeting';
}

function changeFacts(record, changes) {
  const facts = [];
  if (changes.due_date) {
    facts.push(['Previous deadline', record.due_date ? longDate(record.due_date) : 'No date'], ['Proposed deadline', longDate(changes.due_date)]);
    if (record.due_date) {
      const days = daysBetween(record.due_date, changes.due_date);
      facts.push([days > 0 ? 'Deadline extension' : 'Deadline acceleration', plural(Math.abs(days), 'day')]);
    }
    facts.push(['Previous extensions', String(countEvents(record, 'deadline_extended'))]);
  }
  if (changes.owner) facts.push(['Previous owner', record.owner || 'Unassigned'], ['Proposed owner', changes.owner]);
  if (changes.priority) facts.push(['Previous priority', record.priority ? capitalize(record.priority) : 'None'], ['Proposed priority', capitalize(changes.priority)]);
  if (changes.blocker) facts.push(['Blocker', changes.blocker]);
  if (changes.completed) {
    facts.push(['Current status', recordStatus(record)], ['Proposed status', 'Completed'],
      ['Reported completion date', changes.completed.on ? longDate(changes.completed.on) : 'Not stated']);
  }
  return facts;
}

function renderInsight(insight) {
  const card = el('li', { className: 'card insight-card' });
  card.dataset.insight = insight.id;
  const record = findRecord(insight.selected_id);
  const item = itemFor(insight);
  const separate = item ? [actionButton('Create separate commitment', () => separateInsight(insight))] : [];
  const newQuote = sourceQuote({ source_quote: insight.source_quote }, 'From the new meeting');
  const byWording = insight.fallback ? [badge('Matched by wording only', 'neutral')] : [];

  if (!record) {
    const options = insight.candidate_ids.map(findRecord).filter(Boolean);
    card.append(
      el('div', { className: 'badges' }, badge(options.length ? 'Possible match' : 'No longer in your ledger', 'warning', 'icon-alert'), ...byWording),
      el('h3', { textContent: options.length ? 'Is this about a commitment you already track?' : 'The matching commitment was deleted.' }),
      ...(item ? [el('p', { className: 'status', textContent: `New: ${item.text}` })] : []),
      ...newQuote,
      ...(insight.uncertainty ? [el('p', { className: 'hint', textContent: insight.uncertainty })] : []),
      el('ul', { className: 'candidates' }, ...options.map((option) => el('li', {},
        el('div', {},
          el('strong', { textContent: option.text }),
          el('span', { className: 'hint', textContent: `${option.owner || 'Unassigned'}, due ${option.due_date ? shortDate(option.due_date) : 'no date'}, ${meetingName(option)}, ${recordStatus(option)}` })),
        actionButton('Choose', () => updateInsight(insight, { selected_id: option.id }), 'confirm small')))),
      el('div', { className: 'card-actions' }, ...separate,
        actionButton(options.length && !item ? 'None of these' : 'Dismiss suggestion', () => rejectInsight(insight))));
    return card;
  }

  const changes = effectiveChanges(record, insight.changes);
  const kinds = Object.keys(changes);
  const text = kinds.length > 1 ? SEVERAL_TEXT : CHANGE_TEXT[kinds[0]] || DUPLICATE_TEXT;
  const isDone = record.status === 'done';
  // Completing must not skip the required owner and date
  const isStuck = Boolean(changes.completed) && isMissingDetails({ ...record, ...changes });
  const approve = actionButton(text.approve, () => approveInsight(insight), 'confirm');
  approve.disabled = isStuck;

  const reopen = [];
  if (isDone) {
    const checkbox = el('input', { type: 'checkbox', id: `${insight.id}-reopen`, checked: Boolean(insight.reopen) });
    checkbox.addEventListener('change', () => { insight.reopen = checkbox.checked; });
    reopen.push(el('div', { className: 'checkbox' }, checkbox,
      el('label', { htmlFor: checkbox.id, textContent: 'This commitment is already completed. Reopen it as well.' })));
  }

  card.append(
    el('div', { className: 'badges' }, badge(text.title, 'info', 'icon-nodes'), ...byWording, ...(insight.edited ? [badge('Edited by you', 'neutral')] : [])),
    el('h3', { className: 'card-text', textContent: record.text }),
    ...(kinds.length ? [] : [el('p', { className: 'status', textContent: 'This commitment may already exist in your ledger.' })]),
    factList('facts change-facts', [
      ...changeFacts(record, changes),
      ...(changes.owner ? [] : [['Owner', record.owner || 'Unassigned']]),
      ...(changes.due_date ? [] : [['Due date', record.due_date ? shortDate(record.due_date) : 'No date']]),
      ['Original meeting', meetingName(record)],
      ['Match confidence', insight.confidence === null ? 'Not available' : `${insight.confidence}% (AI estimate)`],
    ]),
    ...(insight.explanation ? [el('p', { className: 'explanation', textContent: insight.explanation })] : []),
    ...(insight.uncertainty ? [el('p', { className: 'explanation', textContent: `Please check: ${insight.uncertainty}` })] : []),
    ...newQuote,
    ...sourceQuote(record, 'From the original meeting'),
    ...reopen,
    ...(isStuck ? [el('p', { className: 'field-error', textContent: 'Add the missing owner or date in the ledger before completing this.' })] : []),
    ...(insight.form ? [insightForm(insight, kinds)] : [el('div', { className: 'card-actions' },
      approve,
      ...(kinds.length ? [actionButton(text.edit, () => updateInsight(insight, { form: { ...changes } }))] : []),
      actionButton(text.keep, () => rejectInsight(insight)),
      ...(insight.candidate_ids.length > 1 ? [actionButton('Choose another', () => updateInsight(insight, { selected_id: null }))] : []),
      ...separate)]));
  return card;
}

// Edits the proposed values. Approving is still a separate step.
function insightForm(insight, kinds) {
  const { form } = insight;
  const error = el('p', { className: 'field-error' });
  error.setAttribute('role', 'alert');
  const fields = kinds.map((key) => {
    let input;
    if (key === 'priority') input = el('select', {}, ...PRIORITY_ORDER.map((value) => el('option', { value, textContent: capitalize(value) })));
    else input = el('input', { type: ['due_date', 'completed'].includes(key) ? 'date' : 'text', maxLength: 200, autocomplete: 'off' });
    input.id = `${insight.id}-${key}`;
    if (key === 'completed') input.max = review.meeting.date;
    input.value = key === 'completed' ? form.completed.on || '' : form[key];
    input.addEventListener('input', () => { form[key] = key === 'completed' ? { on: input.value || null } : input.value.trim(); });
    return el('div', { className: 'field' }, el('label', { htmlFor: input.id, textContent: CHANGE_TEXT[key].field }), input);
  });
  const node = el('form', { className: 'edit-form', noValidate: true }, ...fields, error,
    el('div', { className: 'card-actions' },
      el('button', { type: 'submit', className: 'secondary confirm', textContent: 'Save proposal' }),
      actionButton('Cancel', () => updateInsight(insight, { form: null }))));
  node.addEventListener('submit', (event) => {
    event.preventDefault();
    const problem = ('owner' in form && !cleanOwner(form.owner) && 'Please enter an owner.')
      || ('due_date' in form && !isValidDate(form.due_date) && 'Please select a due date.')
      || ('blocker' in form && !form.blocker && 'Please describe the blocker.')
      || (form.completed?.on > review.meeting.date && 'The completion date cannot be after the meeting.');
    if (problem) {
      error.textContent = problem;
      return;
    }
    updateInsight(insight, { changes: { ...insight.changes, ...form }, form: null, edited: true }, { message: 'Proposal updated. Approve it to change the ledger.' });
  });
  return node;
}

function renderCard(item) {
  const card = el('li', { className: `card ${item.state}` });
  card.dataset.item = item.id;
  card.append(...(item.form ? editView(item) : readView(item)));
  return card;
}

function badge(label, tone, iconId) {
  return el('span', { className: `badge ${tone}` }, ...(iconId ? [icon(iconId)] : []), label);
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

function sourceQuote(item, caption = 'Source from meeting notes') {
  return item.source_quote
    ? [el('figure', { className: 'source' },
      el('figcaption', { textContent: caption }),
      el('blockquote', { textContent: item.source_quote }))]
    : [];
}

const formatConfidence = (value) => (Number.isFinite(value) ? `${value}%` : 'Unknown');
const capitalize = (word) => word[0].toUpperCase() + word.slice(1);

// `strict` means every detail is required before saving
function newForm(item, { strict, needsAcknowledgement }) {
  return {
    strict,
    needsAcknowledgement,
    text: item.text,
    owner: item.owner || '',
    due_date: item.due_date || '',
    priority: item.priority || 'medium',
    acknowledged: false,
  };
}

function openReviewForm(item) {
  const strict = item.state === 'pending' && needsReview(item);
  changeItem(item, { form: newForm(item, { strict, needsAcknowledgement: strict && isLowConfidence(item) }) });
}

function readView(item) {
  const openForm = () => openReviewForm(item);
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

// The edit form for Review and the Ledger. `onSave` gets the cleaned values.
// A form that isn't strict can be saved incomplete, which sends the item back to Needs Attention.
function commitmentForm(item, form, { saveLabel, onSave, onCancel }) {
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

  const inputs = {
    text: el('textarea', { rows: 2, required: true }),
    owner: el('input', { type: 'text', autocomplete: 'off', required: form.strict }),
    due_date: el('input', { type: 'date', required: form.strict }),
    priority: el('select', {}, ...['high', 'medium', 'low'].map((value) =>
      el('option', { value, textContent: capitalize(value) }))),
    acknowledged: el('input', { type: 'checkbox', required: true }),
  };
  const save = el('button', {
    type: 'submit', className: 'secondary confirm', textContent: saveLabel,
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
      acknowledged: form.needsAcknowledgement && !form.acknowledged && 'Please review and acknowledge this commitment.',
    };
    for (const [key, message] of Object.entries(messages)) {
      if (!errors[key]) continue;
      if (errors[key].textContent !== (message || '')) errors[key].textContent = message || '';
      inputs[key].setAttribute('aria-invalid', String(Boolean(message) && !(key === 'due_date' && issues.includes('overdue'))));
    }
    save.disabled = form.strict
      ? isMissingDetails(candidate) || (form.needsAcknowledgement && !form.acknowledged)
      : issues.includes('missing_text');
    hint.textContent = !form.strict && !save.disabled && isMissingDetails(candidate)
      ? 'You can save this, but it will need attention again before it can be confirmed.' : '';
  }

  const node = el('form', { className: 'edit-form', noValidate: true },
    ...sourceQuote(item),
    field('text', 'Commitment description', inputs.text),
    el('div', { className: 'edit-row' },
      field('owner', 'Owner', inputs.owner),
      field('due_date', 'Due date', inputs.due_date),
      field('priority', 'Priority', inputs.priority)),
    ...(form.needsAcknowledgement ? [field('acknowledged',
      'I have reviewed this commitment against the original meeting notes and confirm it is accurate.',
      inputs.acknowledged)] : []),
    hint,
    el('div', { className: 'card-actions' }, save, actionButton('Cancel', onCancel)));

  node.addEventListener('submit', (event) => {
    event.preventDefault();
    if (save.disabled) return;
    const { text, owner, due_date, priority } = edited();
    onSave({ text, owner, due_date, priority });
  });
  check();
  return node;
}

// In Review, resolving an item confirms it. Editing one keeps its state if it is still complete.
function editView(item) {
  const { form } = item;
  const onSave = (values) => {
    const changes = { ...values, form: null };
    if (form.strict) {
      Object.assign(changes, { state: 'confirmed', acknowledged: form.acknowledged, confirmed_at: new Date().toISOString() });
      const message = isHumanEdited({ ...item, ...changes }) ? 'Commitment corrected and confirmed.' : 'Commitment confirmed.';
      changeItem(item, changes, { message, moveOn: true });
      return;
    }
    const revoked = revokeIfInvalid(Object.assign(item, changes));
    changeItem(item, {}, { message: revoked ? 'Confirmation removed. This commitment needs attention.' : 'Commitment corrected.' });
  };
  return [commitmentForm(item, form, {
    saveLabel: form.strict ? 'Save & Confirm' : 'Save',
    onSave,
    onCancel: () => changeItem(item, { form: null }),
  })];
}

function toLedgerRecord(item) {
  const record = {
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
    source_quote: item.source_quote,
    original_text: item.original.text,
    original_owner: item.original.owner,
    original_due_date: item.original.due_date,
    original_priority: item.original.priority,
    original_confidence: item.original.confidence,
    human_verified: true,
    human_edited: isHumanEdited(item),
    confirmed_at: item.confirmed_at,
    validation_issues: item.issues_found,
    ...(review.meeting.demo_id && { demo_id: review.meeting.demo_id }),
  };
  return { ...record, history: [createdEvent(record, review.meeting, record.created_at)] };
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

/* Ledger (statuses, metrics, filters and sorting are in ledger-logic.js) */

const ledger = {
  filters: { ...NO_FILTERS },
  sort: 'urgent',
  expanded: new Set(), // ids with their details open
  forms: new Map(), // id to unsaved edit form
  day: todayIso(), // the date the screen was last drawn for
};

const STATUS_BADGES = {
  open: ['Open', 'info', 'icon-clock'],
  overdue: ['Overdue', 'danger', 'icon-alert-circle'],
  attention: ['Needs Attention', 'warning', 'icon-alert'],
  completed: ['Completed', 'success', 'icon-check'],
};
const PRIORITY_TONES = { high: 'danger', medium: 'warning', low: 'neutral' };

function readLedger() {
  const { meeting } = review;
  return buildLedgerItems({
    commitments: store.read('commitments'),
    drafts: attentionItems().map((item) => ({ ...item, meeting_id: meeting.id, created_at: meeting.created_at })),
    meetings: meeting ? [...store.read('meetings'), meeting] : store.read('meetings'),
    today: todayIso(),
  });
}

function openLedger() {
  $('ledger-error').textContent = '';
  renderLedger();
}

const hasFilters = () => Object.keys(NO_FILTERS).some((key) => ledger.filters[key] !== NO_FILTERS[key]);

function setFilters(changes) {
  Object.assign(ledger.filters, changes);
  renderLedger();
}

// The active filters in words, for the result count and the follow-up summary
function describeFilters() {
  const { search, owner, status, priority, meeting, due, signal } = ledger.filters;
  return [
    search.trim() && `matching "${search.trim()}"`,
    owner !== 'all' && (owner === 'none' ? 'Unassigned' : owner.slice('name:'.length)),
    status !== 'all' && STATUS_LABELS[status],
    priority !== 'all' && `${capitalize(priority)} priority`,
    meeting !== 'all' && meeting,
    due !== 'all' && (due === 'today' ? 'Due today' : 'Due in next 7 days'),
    signal !== 'all' && SIGNALS[signal].filter,
  ].filter(Boolean).join(', ');
}

function setOptions(select, options, key) {
  // A filter whose last commitment has gone would otherwise hide everything
  if (!options.some(([value]) => value === ledger.filters[key])) ledger.filters[key] = 'all';
  select.replaceChildren(...options.map(([value, textContent]) => el('option', { value, textContent })));
  select.value = ledger.filters[key];
}

function renderFilterControls(items) {
  const unique = (values) => [...new Set(values.filter(Boolean))].sort((a, b) => a.localeCompare(b));
  setOptions($('filter-owner'), [
    ['all', 'Everyone'],
    ...unique(items.map((item) => item.owner)).map((name) => [`name:${name}`, name]),
    ...(items.some((item) => !item.owner) ? [['none', 'Unassigned']] : []),
  ], 'owner');
  setOptions($('filter-meeting'), [
    ['all', 'All meetings'],
    ...unique(items.map((item) => item.meeting_title)).map((title) => [title, title]),
  ], 'meeting');
  $('filter-status').value = ledger.filters.status;
  $('filter-priority').value = ledger.filters.priority;
  $('sort').value = ledger.sort;
  if ($('search').value !== ledger.filters.search) $('search').value = ledger.filters.search;
}

function renderLedger() {
  const today = todayIso();
  ledger.day = today;
  const items = readLedger();
  $('ledger-empty').hidden = items.length > 0;
  $('ledger-dashboard').hidden = !items.length;
  updateNavigation();
  if (!items.length) return;

  renderFilterControls(items);
  renderDashboard(ledgerMetrics(items, today));
  renderSignals(items);

  const visible = sortItems(filterItems(items, ledger.filters, today), ledger.sort);
  const scope = describeFilters();
  $('ledger-result').textContent = `Showing ${visible.length} of ${plural(items.length, 'commitment')}`
    + (scope ? `. Filters: ${scope}` : '');
  $('clear-filters').hidden = !scope;
  $('ledger-table').hidden = !visible.length;
  $('ledger-no-match').hidden = visible.length > 0;
  $('copy').disabled = !visible.length;
  for (const body of $('ledger-table').querySelectorAll('tbody')) body.remove();
  $('ledger-table').append(...visible.map(renderLedgerItem));
}

function renderDashboard(metrics) {
  for (const card of document.querySelectorAll('.summary-card')) {
    card.querySelector('.summary-count').textContent = metrics[card.dataset.status];
    card.setAttribute('aria-pressed', String(ledger.filters.status === card.dataset.status));
  }
  const rate = metrics.completion_rate;
  $('completion-rate').textContent = rate === null ? '—' : formatPercent(rate);
  $('completion-detail').textContent = rate === null
    ? 'No confirmed commitments yet' : `${metrics.completed} of ${metrics.accepted} completed`;
  $('completion-bar').value = rate || 0;
  $('due-today-count').textContent = metrics.due_today;
  $('due-week-count').textContent = metrics.due_this_week;
  for (const [id, due] of [['due-today', 'today'], ['due-week', 'week']]) {
    $(id).setAttribute('aria-pressed', String(ledger.filters.due === due));
  }
  const { oldest } = metrics;
  $('oldest-age').textContent = oldest ? plural(oldest.age, 'day') : '—';
  $('oldest-empty').hidden = Boolean(oldest);
  $('oldest-more').hidden = !oldest;
  $('oldest-detail').textContent = oldest ? `${oldest.text} (${oldest.owner})` : '';
}

// Hidden until a later meeting, or an edit, has changed something
function renderSignals(items) {
  const counts = signalCounts(items.filter((item) => !item.is_draft).map((item) => item.record));
  $('signals').hidden = Object.values(counts).every((count) => !count);
  $('signal-row').replaceChildren(...Object.entries(SIGNALS).map(([key, { label, unit }]) => {
    const button = el('button', { type: 'button', className: 'insight' },
      el('span', { className: 'insight-label', textContent: label }),
      el('span', { className: 'insight-value', textContent: plural(counts[key], unit) }));
    button.disabled = !counts[key];
    button.setAttribute('aria-pressed', String(ledger.filters.signal === key));
    button.addEventListener('click', () => {
      setFilters({ signal: ledger.filters.signal === key ? 'all' : key, status: 'all', due: 'all' });
      $('signal-row').children[Object.keys(SIGNALS).indexOf(key)].focus({ preventScroll: true });
    });
    return button;
  }));
}

function initials(name) {
  const parts = name.trim().split(/\s+/);
  return [parts[0], ...(parts.length > 1 ? [parts.at(-1)] : [])].map((part) => [...part][0].toUpperCase()).join('');
}

function ownerCell(item) {
  const avatar = el('span', { className: `avatar ${item.owner ? '' : 'missing'}`, textContent: item.owner ? initials(item.owner) : '?' });
  avatar.setAttribute('aria-hidden', 'true');
  return el('span', { className: 'owner' }, avatar, el('span', { textContent: item.owner || 'Unassigned' }));
}

const shortDate = (iso) => {
  const [year, month, day] = iso.split('-').map(Number);
  return new Date(year, month - 1, day).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
};

function dueCell(item) {
  if (!item.due_date) return ['No date'];
  const days = daysBetween(todayIso(), item.due_date);
  if (item.status === 'open' && days < 2) return [days === 0 ? 'Today' : 'Tomorrow'];
  if (item.status !== 'overdue') return [shortDate(item.due_date)];
  return [shortDate(item.due_date), el('span', { className: 'overdue-by', textContent: `${plural(item.days_overdue, 'day')} overdue` })];
}

function formatAge(age) {
  if (age === null) return '—';
  return age === 0 ? 'Today' : plural(age, 'day');
}

// One <tbody> per commitment: a row, plus a second row when details or the edit form are open
function renderLedgerItem(item) {
  const open = ledger.expanded.has(item.id) || ledger.forms.has(item.id);
  const checkbox = el('input', { type: 'checkbox', id: `done-${item.id}`, checked: item.status === 'completed' });
  checkbox.setAttribute('aria-label', item.status === 'attention'
    ? `Resolve before completing: ${item.text}` : `Completed: ${item.text}`);
  checkbox.disabled = item.status === 'attention';
  checkbox.addEventListener('change', () => setDone(item, checkbox.checked));

  const title = el('button', { type: 'button', className: 'row-title', id: `title-${item.id}` },
    el('span', { textContent: item.text }), icon('icon-chevron'));
  title.setAttribute('aria-expanded', String(open));
  title.addEventListener('click', () => toggleDetails(item));

  const cell = (label, className, ...content) => {
    const td = el('td', { className }, ...content);
    td.dataset.label = label;
    td.setAttribute('role', 'cell');
    return td;
  };
  const row = el('tr', { className: 'ledger-row' },
    cell('', 'col-check', checkbox),
    cell('', 'col-title', title, el('span', { className: 'row-meeting', textContent: item.meeting_title }), ...rowTags(item)),
    cell('Owner', 'col-owner', ownerCell(item)),
    cell('Due date', 'col-due', ...dueCell(item)),
    cell('Priority', 'col-priority', item.priority ? badge(capitalize(item.priority), PRIORITY_TONES[item.priority]) : '—'),
    cell('Age', 'col-age', formatAge(item.age)),
    cell('Status', 'col-status', badge(...STATUS_BADGES[item.status])),
    cell('', 'col-actions', ...itemActions(item)));
  row.setAttribute('role', 'row');

  const body = el('tbody', { className: `ledger-item ${item.status}` }, row);
  body.setAttribute('role', 'rowgroup');
  if (open) {
    const td = el('td', { colSpan: 8 }, ...(ledger.forms.has(item.id) ? [ledgerForm(item)] : itemDetails(item)));
    td.setAttribute('role', 'cell');
    const extra = el('tr', { className: 'ledger-extra' }, td);
    extra.setAttribute('role', 'row');
    body.append(extra);
  }
  return body;
}

function rowTags(item) {
  const { signals } = item;
  const times = (count) => (count === 1 ? 'once' : count === 2 ? 'twice' : `${count} times`);
  const labels = [
    signals.blocked && ['Blocked', 'warning'],
    signals.meetings > 1 && [`Discussed in ${signals.meetings} meetings`],
    signals.extensions > 0 && [`Deadline extended ${times(signals.extensions)}`],
    signals.owner_changes > 0 && ['Ownership changed'],
  ].filter(Boolean);
  if (!labels.length && !item.record.demo_id) return [];
  return [el('span', { className: 'row-tags' },
    ...(item.record.demo_id ? [el('span', { className: 'tag', textContent: 'Demo' })] : []),
    ...labels.map(([textContent, tone = '']) => {
      const button = el('button', { type: 'button', className: `tag ${tone}`, textContent });
      button.setAttribute('aria-label', `${textContent}. Show history for ${item.text}`);
      button.addEventListener('click', () => openHistory(item));
      return button;
    }))];
}

function openHistory(item) {
  ledger.forms.delete(item.id);
  ledger.expanded.add(item.id);
  renderLedger();
  const heading = $(`history-${item.id}`);
  heading.scrollIntoView({ block: 'center' });
  heading.focus({ preventScroll: true });
}

function itemActions(item) {
  const menuButton = (label, onClick, className = '') => {
    const button = el('button', { type: 'button', className, textContent: label });
    button.addEventListener('click', onClick);
    return button;
  };
  const resolve = () => resolveItem(item);
  const summary = el('summary', {}, icon('icon-more'));
  summary.setAttribute('aria-label', `Actions for ${item.text}`);
  const menu = el('details', { className: 'menu' }, summary, el('div', { className: 'menu-items' },
    menuButton(ledger.expanded.has(item.id) ? 'Hide details' : 'View details', () => toggleDetails(item)),
    ...(item.status === 'attention' ? [menuButton('Resolve', resolve)] : [
      menuButton('Edit', () => openLedgerForm(item)),
      item.status === 'completed'
        ? menuButton('Reopen', () => setDone(item, false))
        : menuButton('Mark complete', () => setDone(item, true)),
    ]),
    ...(item.signals.blocked ? [menuButton('Resolve blocker', () => resolveBlocker(item))] : []),
    // A draft is dismissed in Review, where the decision is recorded
    ...(item.is_draft ? [] : [menuButton('Delete', () => deleteCommitment(item), 'destructive')])));
  return item.status === 'attention'
    ? [actionButton('Resolve', resolve, 'confirm small'), menu]
    : [menu];
}

// Only one actions menu stays open, and Escape or a click elsewhere closes it
function closeMenus(except) {
  for (const menu of document.querySelectorAll('.menu[open]')) if (menu !== except) menu.open = false;
}
document.addEventListener('click', (event) => closeMenus(event.target.closest('.menu')));
document.addEventListener('keydown', (event) => {
  const menu = event.key === 'Escape' && document.querySelector('.menu[open]');
  if (!menu) return;
  menu.open = false;
  menu.querySelector('summary').focus();
});

function toggleDetails(item) {
  if (ledger.forms.has(item.id)) return;
  if (!ledger.expanded.delete(item.id)) ledger.expanded.add(item.id);
  renderLedger();
  focusItem(item.id);
}

function focusItem(id) {
  ($(`title-${id}`) || $('search')).focus({ preventScroll: true });
}

function formatTimestamp(timestamp) {
  return localDay(timestamp)
    ? new Date(timestamp).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : null;
}

function itemDetails(item) {
  const { record } = item;
  const verified = item.is_draft ? 'Awaiting review' : record.human_verified ? 'Human verified' : 'Not recorded';
  const facts = [
    ['Owner', item.owner || 'Unassigned'],
    ['Meeting', item.meeting_title],
    ['Meeting date', item.meeting_date && shortDate(item.meeting_date)],
    ['Due date', item.due_date ? shortDate(item.due_date) : 'No date'],
    ['Priority', item.priority && capitalize(item.priority)],
    ['Status', STATUS_LABELS[item.status]],
    ['Age', item.age !== null && formatAge(item.age)],
    ['AI confidence', formatConfidence(record.original_confidence ?? record.confidence)],
    ['Verification', verified],
    ['Confirmed', formatTimestamp(record.confirmed_at)],
    ['Completed', item.status === 'completed' && formatTimestamp(record.done_at)],
    ['Reported completed on', item.status === 'completed' && isValidDate(record.reported_done_on) && shortDate(record.reported_done_on)],
    ['Blocked by', item.signals.blocked && record.blocker.reason],
  ].filter(([, value]) => value);
  return [
    el('p', { className: 'full-text', textContent: item.text }),
    factList('facts', facts),
    ...sourceQuote(record),
    ...(item.is_draft ? [] : [commitmentHistory(item)]),
    ...correctionDetails(item),
  ];
}

const EVENT_TITLES = {
  created: 'Commitment created',
  discussed: 'Discussed again',
  deadline_extended: 'Deadline extended',
  deadline_moved_earlier: 'Deadline moved earlier',
  deadline_set: 'Deadline set',
  owner_changed: 'Ownership changed',
  priority_changed: 'Priority changed',
  description_changed: 'Description changed',
  blocked: 'Blocked',
  blocker_resolved: 'Blocker resolved',
  completed: 'Completion confirmed',
  reopened: 'Reopened',
};

function eventDetail({ type, before, after }) {
  const date = (iso) => (isValidDate(iso) ? shortDate(iso) : 'No date');
  if (type === 'created') return `${after.owner} agreed to: ${after.text}. Due ${date(after.due_date)}.`;
  if (type.startsWith('deadline_')) {
    const days = isValidDate(before.due_date) ? daysBetween(before.due_date, after.due_date) : 0;
    return `${date(before.due_date)} → ${date(after.due_date)}${days ? ` (${days > 0 ? '+' : '−'}${plural(Math.abs(days), 'day')})` : ''}`;
  }
  if (type === 'owner_changed') return `${before.owner || 'Unassigned'} → ${after.owner}`;
  if (type === 'priority_changed') return `${before.priority ? capitalize(before.priority) : 'None'} → ${capitalize(after.priority)}`;
  if (type === 'description_changed') return `${before.text} → ${after.text}`;
  if (type === 'blocked') return after.blocker;
  if (type === 'blocker_resolved') return before.blocker;
  if (type === 'completed' && after.reported_on) return `Reported finished on ${date(after.reported_on)}`;
  return '';
}

function commitmentHistory({ id, record }) {
  const history = historyOf(record);
  const heading = el('h3', { id: `history-${id}`, tabIndex: -1, textContent: 'Commitment history' });
  const isComplete = history.some((event) => event.type === 'created');
  return el('section', { className: 'history' }, heading,
    ...(isComplete ? [] : [el('p', { className: 'hint', textContent: 'Earlier history was not recorded for this commitment.' })]),
    el('ol', { className: 'timeline' }, ...history.map((event) => {
      const day = event.meeting_date || localDay(event.recorded_at);
      const detail = eventDetail({ ...event, before: event.before || {}, after: event.after || {} });
      return el('li', {},
        el('p', { className: 'hint', textContent: day ? longDate(day) : 'Date unknown' }),
        el('p', { className: 'event-title', textContent: EVENT_TITLES[event.type] || 'Updated' }),
        ...(detail ? [el('p', { textContent: detail })] : []),
        ...(event.source_quote && event.type !== 'created' ? [el('blockquote', { textContent: event.source_quote })] : []),
        el('p', { className: 'hint', textContent: event.meeting_title ? `Meeting: ${event.meeting_title}` : 'Changed in the ledger' }));
    })));
}

function resolveBlocker(item) {
  if (changeCommitment(item, { blocker: null })) toast('Blocker resolved.', () => restoreCommitment(item));
  renderLedger();
  focusItem(item.id);
}

// Only for items saved with the AI's original answer
function correctionDetails({ record, owner, due_date, priority, text }) {
  if (!('original_confidence' in record)) return [];
  const originalDue = isValidDate(record.original_due_date) ? record.original_due_date : null;
  const show = {
    owner: (value) => value || 'Unassigned',
    'due date': (value) => (value ? longDate(value) : 'No date'),
    priority: (value) => (value ? capitalize(value) : 'None'),
    description: (value) => value,
  };
  const rows = [
    ['owner', cleanOwner(record.original_owner), owner],
    ['due date', originalDue, due_date],
    ['priority', record.original_priority, priority],
    ['description', record.original_text, text],
  ].filter(([, before, after]) => before !== after)
    .flatMap(([name, before, after]) => [[`Original ${name}`, show[name](before)], [`Current ${name}`, show[name](after)]]);
  return [el('details', { className: 'help' },
    el('summary', { textContent: 'AI extraction and human corrections' }),
    ...(rows.length ? [] : [el('p', { textContent: 'No corrections. This matches what the AI extracted.' })]),
    factList('facts corrections', [
      ...rows,
      ['Original AI confidence', formatConfidence(record.original_confidence)],
      ['Verification', record.human_verified ? 'Human verified' : 'Not recorded'],
    ]))];
}

// Drafts are resolved in Review. Older ledger items with missing details are fixed in place.
function resolveItem(item) {
  if (!item.is_draft) {
    openLedgerForm(item);
    return;
  }
  showScreen('review');
  openReviewForm(review.items.find((draft) => draft.id === item.id));
}

function openLedgerForm(item) {
  const needsAcknowledgement = item.status === 'attention' && !item.record.human_verified && isLowConfidence(item.record);
  ledger.forms.set(item.id, newForm(item, { strict: true, needsAcknowledgement }));
  renderLedger();
  const form = document.querySelector(`[id^="${item.id}-"]`)?.closest('form');
  form?.querySelector('[aria-invalid="true"], textarea').focus();
}

function closeLedgerForm(id) {
  ledger.forms.delete(id);
  renderLedger();
  focusItem(id);
}

function ledgerForm(item) {
  const resolving = item.status === 'attention';
  return commitmentForm(item.record, ledger.forms.get(item.id), {
    saveLabel: resolving ? 'Save & Confirm' : 'Save',
    onCancel: () => closeLedgerForm(item.id),
    onSave: (values) => {
      const confirmation = resolving ? { human_verified: true, confirmed_at: new Date().toISOString() } : {};
      if (!changeCommitment(item, values, confirmation)) return;
      closeLedgerForm(item.id);
      toast(resolving ? 'Commitment confirmed.' : 'Commitment updated.');
    },
  });
}

function saveCommitments(change) {
  $('ledger-error').textContent = '';
  try {
    store.write('commitments', change(store.read('commitments')));
    return true;
  } catch {
    $('ledger-error').textContent = 'Could not save. This browser is blocking storage or it is full.';
    return false;
  }
}

const replaceCommitment = (id, replace) => saveCommitments((records) =>
  records.map((record) => (record?.id === id ? replace(record) : record)));

// A change made by hand in the ledger. It goes into the history too, so the timeline has no gaps.
const changeCommitment = (item, changes, extra = {}) => replaceCommitment(item.id, (record) => ({
  ...applyChanges(record, changes, { id: newId(), now: new Date().toISOString() }), ...extra,
}));

// Undo puts back the exact record from before the change
function restoreCommitment(item) {
  replaceCommitment(item.id, () => item.record);
  renderLedger();
}

function setDone(item, done) {
  const refresh = () => {
    renderLedger();
    ($(`done-${item.id}`) || $('search')).focus({ preventScroll: true });
  };
  if (item.status !== 'attention') {
    if (changeCommitment(item, done ? { completed: { on: null } } : { reopened: true })) {
      toast(done ? 'Commitment completed.' : 'Commitment reopened.', () => {
        restoreCommitment(item);
        refresh();
      });
    }
  }
  refresh();
}

function deleteCommitment(item) {
  if (!confirm(`Delete "${item.text}"? This can't be undone.`)) return;
  if (saveCommitments((records) => records.filter((record) => record?.id !== item.id))) toast('Commitment deleted.');
  ledger.expanded.delete(item.id);
  ledger.forms.delete(item.id);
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
  const today = todayIso();
  const items = filterItems(readLedger(), ledger.filters, today);
  $('ledger-error').textContent = '';
  try {
    await copyText(followUpSummary(items, describeFilters(), today));
    toast('Follow-up summary copied.');
  } catch {
    $('ledger-error').textContent = 'Could not copy. Your browser blocked clipboard access.';
  }
});

for (const card of document.querySelectorAll('.summary-card')) {
  card.addEventListener('click', () => {
    const { status } = card.dataset;
    setFilters({ status: ledger.filters.status === status ? 'all' : status, due: 'all', signal: 'all' });
  });
}
for (const [id, due] of [['due-today', 'today'], ['due-week', 'week']]) {
  $(id).addEventListener('click', () => setFilters({ due: ledger.filters.due === due ? 'all' : due, status: 'all' }));
}
for (const key of ['owner', 'priority', 'meeting']) {
  $(`filter-${key}`).addEventListener('change', (event) => setFilters({ [key]: event.target.value }));
}
$('filter-status').addEventListener('change', (event) => setFilters({ status: event.target.value, due: 'all' }));
$('search').addEventListener('input', (event) => setFilters({ search: event.target.value }));
$('sort').addEventListener('change', (event) => {
  ledger.sort = event.target.value;
  renderLedger();
});
for (const id of ['clear-filters', 'clear-filters-empty']) {
  $(id).addEventListener('click', () => {
    setFilters({ ...NO_FILTERS });
    $('search').focus({ preventScroll: true });
  });
}
$('toggle-filters').addEventListener('click', () => {
  const open = $('ledger-filters').classList.toggle('open');
  $('toggle-filters').setAttribute('aria-expanded', String(open));
});
$('empty-capture').addEventListener('click', () => showScreen('capture'));
$('empty-sample').addEventListener('click', () => {
  showScreen('capture');
  $('samples').classList.remove('collapsed');
  $('sample-cards').querySelector('button').focus();
});

// Overdue and due-today counts change at midnight, even if the page is left open
function refreshDates() {
  if (todayIso() === ledger.day || document.activeElement.closest('form')) return;
  ledger.day = todayIso();
  if (currentScreen === 'ledger') renderLedger();
  if (currentScreen === 'review') renderReview();
  updateNavigation();
}
setInterval(refreshDates, 60000);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  if (currentScreen === 'ledger' && !document.activeElement.closest('form')) renderLedger();
  refreshDates();
});

/* Stats */

const formatCost = (usd) => `$${usd.toFixed(4)}`;
const formatPercent = (value) => `${Math.round(value * 100)}%`;

function factList(className, facts) {
  return el('dl', { className }, ...facts.map(([name, value]) =>
    el('div', {}, el('dt', { textContent: name }), el('dd', { textContent: value }))));
}

const formatSeconds = (ms) => `${(ms / 1000).toFixed(1)} s`;

function renderRuns() {
  const titles = new Map(store.read('meetings').map((meeting) => [meeting.id, meeting.title]));
  const all = store.read('runs').reverse();
  const runs = all.filter((run) => run.type !== 'reconciliation'); // older runs have no type
  const comparisons = all.filter((run) => run.type === 'reconciliation');
  const byMeeting = new Map(comparisons.map((run) => [run.meeting_id, run]));
  const total = (list, key) => list.reduce((sum, run) => sum + (run[key] || 0), 0);
  $('run-totals').replaceChildren(...factList('', [
    ['Total extractions', runs.length],
    ['Average latency', runs.length ? formatSeconds(total(runs, 'latency_ms') / runs.length) : '—'],
    ['Average extraction cost', runs.length ? formatCost(total(runs, 'cost_usd') / runs.length) : '—'],
    ['Average cost per meeting', runs.length ? formatCost(total(all, 'cost_usd') / runs.length) : '—'],
    ['Total estimated cost', runs.length ? formatCost(total(all, 'cost_usd')) : '—'],
  ]).children);
  renderComparisons(comparisons, total);
  $('runs-empty').hidden = runs.length > 0;
  $('runs').hidden = !runs.length;
  $('runs').replaceChildren(...runs.map((run) => {
    const comparison = byMeeting.get(run.meeting_id);
    return el('li', { className: 'run' },
      el('p', { className: 'run-title', textContent: titles.get(run.meeting_id) || 'Unknown meeting' }),
      el('p', { className: 'row-meta' },
        el('span', { textContent: new Date(run.created_at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) }),
        el('span', { textContent: run.model })),
      ...(comparison ? [el('p', { className: 'run-step', textContent: 'Commitment extraction' })] : []),
      runFacts(run),
      ...(comparison ? [
        el('p', { className: 'run-step', textContent: 'Cross-meeting comparison' }),
        comparison.fallback
          ? el('p', { className: 'status', textContent: 'The AI comparison failed, so matches used wording only. No usage was reported.' })
          : runFacts(comparison),
        el('p', { className: 'status', textContent: `Meeting total: ${formatCost(run.cost_usd + (comparison.cost_usd || 0))}` }),
      ] : []));
  }));
}

function runFacts(run) {
  return factList('facts', [
    ['Input tokens', run.input_tokens.toLocaleString()],
    ['Output tokens', run.output_tokens.toLocaleString()],
    ['Estimated cost', formatCost(run.cost_usd)],
    ['Latency', `${run.latency_ms.toLocaleString()} ms`],
  ]);
}

function renderComparisons(comparisons, total) {
  const matches = store.read('matches');
  const inMatchState = (...states) => matches.filter((match) => states.includes(match.state)).length;
  const completed = comparisons.filter((run) => !run.fallback);
  $('comparison-group').hidden = !comparisons.length;
  $('comparison-totals').replaceChildren(...factList('', [
    ['AI comparisons', completed.length],
    ['Candidates evaluated', total(comparisons, 'candidates')],
    ['Matches suggested', total(comparisons, 'matches')],
    ['Approved', inMatchState('approved')],
    ['Rejected', inMatchState('rejected', 'separate')],
    ['Wording-only fallbacks', comparisons.length - completed.length],
    ['Average latency', completed.length ? formatSeconds(total(completed, 'latency_ms') / completed.length) : '—'],
    ['Total estimated cost', completed.length ? formatCost(total(completed, 'cost_usd')) : '—'],
  ]).children);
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
    const { enabled } = await response.json();
    $('eval-card').hidden = !enabled;
    $('match-eval-card').hidden = !enabled;
  } catch {
    $('eval-card').hidden = true;
    $('match-eval-card').hidden = true;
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

/* Matching eval */

const RELATIONSHIP_NAMES = {
  POSSIBLE_DUPLICATE: 'Same commitment', DEADLINE_CHANGED: 'Deadline change', OWNER_CHANGED: 'Ownership change',
  PRIORITY_CHANGED: 'Priority change', COMPLETION_REPORTED: 'Completed', BLOCKER_REPORTED: 'Blocked',
  MULTIPLE_CHANGES: 'Several changes', UNCERTAIN: 'Unclear, ask a person',
};

function showMatchScores(result) {
  const score = (key) => (Number.isFinite(result?.[key]) ? formatPercent(result[key]) : '—');
  $('match-eval-scores').replaceChildren(...factList('', [
    ['Precision', score('precision')],
    ['Recall', score('recall')],
    ['F1', score('f1')],
    ['Right commitment', score('selection_accuracy')],
    ['Right relationship', score('relationship_accuracy')],
    ['Right field changes', score('field_accuracy')],
  ]).children);
}

function renderMatchCase({ id, notes, names, error, matched = [], missed = [], extra = [] }) {
  const name = id.replaceAll('-', ' ');
  const describe = (match) => {
    if (!match) return 'No match';
    const values = Object.entries(match.changes).map(([key, value]) =>
      (key === 'completed' ? `finished ${value.on ? shortDate(value.on) : '(no date)'}` : key === 'due_date' ? shortDate(value) : value));
    return `${RELATIONSHIP_NAMES[match.relationship]}: ${match.candidate_ids.map((key) => names[key]).join(' or ')}${values.length ? ` (${values.join(', ')})` : ''}`;
  };
  const pairs = [...matched, ...missed.map((expected) => ({ expected })), ...extra.map((predicted) => ({ predicted }))];
  const wrong = missed.length + extra.length + matched.filter(({ expected, predicted }) => expected.relationship !== predicted.relationship).length;
  return el('details', { className: 'eval-case' },
    el('summary', {},
      el('span', { className: 'eval-name', textContent: capitalize(name) }),
      el('span', { className: 'eval-result', textContent: error ? 'Did not run' : wrong ? 'Differs from expected' : 'As expected' })),
    el('p', { className: 'eval-notes', textContent: notes }),
    ...(error ? [el('p', { className: 'error', textContent: error })] : []),
    ...pairs.map(({ expected, predicted }) => factList('comparison', [['Expected', describe(expected)], ['AI found', describe(predicted)]])),
    ...(!error && !pairs.length ? [el('p', { className: 'status', textContent: 'No match expected, and the AI found none.' })] : []));
}

$('run-match-eval').addEventListener('click', async () => {
  const button = $('run-match-eval');
  button.disabled = true;
  button.textContent = 'Running matching eval…';
  $('match-eval-error').textContent = '';
  $('match-eval-status').textContent = 'This can take up to a minute.';
  $('match-eval-cases').hidden = true;
  showMatchScores(null);
  try {
    const result = await postJson('/api/reconcile-eval', {});
    showMatchScores(result);
    $('match-eval-cases').replaceChildren(el('h3', { textContent: 'Case by case' }), ...result.cases.map(renderMatchCase));
    $('match-eval-cases').hidden = false;
    $('match-eval-status').textContent = `${result.matched} matched, ${result.missed} missed, ${plural(result.extra, 'false match')}. `
      + `This eval cost ${formatCost(result.cost_usd)}, with an average of ${formatSeconds(result.average_latency_ms)} per case.`
      + (result.cases_failed ? ` ${result.cases_failed} of ${result.cases_total} cases failed to run and are not counted.` : '');
  } catch (error) {
    $('match-eval-status').textContent = '';
    $('match-eval-error').textContent = error.message;
  } finally {
    button.disabled = false;
    button.textContent = 'Run matching eval';
  }
});

showScores(null);
showMatchScores(null);
restoreDraft();
renderReview();
updateWordCount();
showIfExtractionIsOff();
