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
  append(name, records) {
    localStorage.setItem(`handoff.${name}`, JSON.stringify([...this.read(name), ...records]));
  },
};

// crypto.randomUUID needs https, which a phone on the local network won't have
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 10);

function todayIso() {
  const now = new Date();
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
  for (const screen of ['capture', 'review']) $(`screen-${screen}`).hidden = screen !== name;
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

async function requestExtraction(notes, meetingDate) {
  let response;
  try {
    response = await fetch('/api/extract', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ notes, meeting_date: meetingDate }),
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
    const result = await requestExtraction(notes, date);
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

updateReview();
