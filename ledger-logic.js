// What the ledger knows about each commitment: status, age, metrics, filters, order and
// the follow-up summary. No page code here. Dates are compared as calendar days
// (YYYY-MM-DD), so time zones and clock changes can't shift them.

const STATUS_ORDER = ['overdue', 'attention', 'open', 'completed'];
const STATUS_LABELS = { overdue: 'Overdue', attention: 'Needs Attention', open: 'Open', completed: 'Completed' };
const PRIORITY_ORDER = ['high', 'medium', 'low'];

const daysBetween = (from, to) =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000);

// The local calendar day of a timestamp, or null when it is missing or malformed
function localDay(timestamp) {
  const date = new Date(timestamp ?? NaN);
  return Number.isNaN(date.getTime()) ? null : todayIso(date);
}

// Exactly one status per commitment, checked in this order
function classify(record, today) {
  if (record.status === 'done') return 'completed';
  if (record.is_draft || record.human_verified === false || isMissingDetails(record)) return 'attention';
  return record.due_date < today ? 'overdue' : 'open';
}

// One spelling per person, ignoring capitals: the most common one, or the first on a tie
function ownerSpellings(records) {
  const counts = new Map();
  for (const { owner } of records) {
    const name = cleanOwner(owner);
    if (name) counts.set(name, (counts.get(name) || 0) + 1);
  }
  const spellings = new Map();
  for (const [name, count] of counts) {
    const key = name.toLowerCase();
    if (count > (counts.get(spellings.get(key)) || 0)) spellings.set(key, name);
  }
  return spellings;
}

// Joins ledger records, unresolved review drafts and meetings into one list for display.
// A draft that is already in the ledger is counted once, as the ledger record.
function buildLedgerItems({ commitments, drafts, meetings, today }) {
  const meetingsById = new Map(meetings.filter(Boolean).map((meeting) => [meeting.id, meeting]));
  const byId = new Map();
  for (const record of [...commitments, ...drafts.map((draft) => ({ ...draft, is_draft: true }))]) {
    if (record && typeof record === 'object' && !byId.has(record.id)) byId.set(record.id, record);
  }
  const spellings = ownerSpellings(byId.values()); // display only, saved records are not changed
  return [...byId.values()].map((record) => {
    const meeting = meetingsById.get(record.meeting_id);
    const status = classify(record, today);
    const meetingDate = isValidDate(meeting?.date) ? meeting.date : null;
    const started = meetingDate || localDay(record.created_at);
    const ended = status === 'completed' ? localDay(record.done_at) : today;
    return {
      record,
      id: record.id,
      is_draft: Boolean(record.is_draft),
      status,
      text: (typeof record.text === 'string' && record.text.trim()) || 'Untitled commitment',
      owner: spellings.get(cleanOwner(record.owner)?.toLowerCase()) || null,
      due_date: isValidDate(record.due_date) ? record.due_date : null,
      no_due_date: record.no_due_date === true,
      priority: PRIORITY_ORDER.includes(record.priority) ? record.priority : null,
      meeting_title: meeting?.title || 'Unknown meeting',
      meeting_date: meetingDate,
      started,
      age: started && ended ? Math.max(0, daysBetween(started, ended)) : null,
      signals: historySignals(record), // from commitment-intelligence.js
      days_overdue: status === 'overdue' ? daysBetween(record.due_date, today) : 0,
    };
  });
}

const isDueToday = (item, today) => item.status === 'open' && item.due_date === today;
const isDueThisWeek = (item, today) => item.status === 'open' && item.due_date > today && daysBetween(today, item.due_date) <= 7;

// Every count covers the same items: the four statuses add up to `total`, which is also
// what the list shows and what the completion rate is measured against.
function ledgerMetrics(items, today) {
  const count = (test) => items.filter(test).length;
  const total = items.length;
  const completed = count((item) => item.status === 'completed');
  const active = items.filter((item) => ['open', 'overdue'].includes(item.status) && item.age !== null);
  return {
    open: count((item) => item.status === 'open'),
    overdue: count((item) => item.status === 'overdue'),
    attention: count((item) => item.status === 'attention'),
    completed,
    total,
    completion_rate: total ? completed / total : null,
    due_today: count((item) => isDueToday(item, today)),
    due_this_week: count((item) => isDueThisWeek(item, today)),
    oldest: active.reduce((oldest, item) => (!oldest || item.age > oldest.age ? item : oldest), null),
  };
}

const NO_FILTERS = { search: '', owner: 'all', status: 'all', priority: 'all', meeting: 'all', due: 'all', signal: 'all' };

function filterItems(items, filters, today) {
  const search = filters.search.trim().toLowerCase();
  return items.filter((item) =>
    (!search || [item.text, item.owner || 'Unassigned', item.meeting_title].some((value) => value.toLowerCase().includes(search)))
    && (filters.owner === 'all' || (filters.owner === 'none' ? !item.owner : `name:${item.owner}` === filters.owner))
    && (filters.status === 'all' || item.status === filters.status)
    && (filters.priority === 'all' || item.priority === filters.priority)
    && (filters.meeting === 'all' || item.meeting_title === filters.meeting)
    && (filters.signal === 'all' || (!item.is_draft && SIGNALS[filters.signal].test(item.signals)))
    && (filters.due === 'all' || (filters.due === 'today' ? isDueToday(item, today) : isDueThisWeek(item, today))));
}

// Missing values always sort last
function compare(a, b, direction = 1) {
  if (a === b) return 0;
  if (a === null || a === undefined) return 1;
  if (b === null || b === undefined) return -1;
  return (typeof a === 'string' ? a.localeCompare(b) : a - b) * direction;
}

function byUrgency(a, b) {
  return STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status)
    || (a.status === 'completed'
      ? compare(a.record.done_at, b.record.done_at, -1)
      : compare(a.due_date, b.due_date));
}

const priorityRank = (item) => (item.priority ? PRIORITY_ORDER.indexOf(item.priority) : null);

const SORTS = {
  urgent: byUrgency,
  due_asc: (a, b) => compare(a.due_date, b.due_date),
  due_desc: (a, b) => compare(a.due_date, b.due_date, -1),
  oldest: (a, b) => compare(a.started, b.started),
  newest: (a, b) => compare(a.started, b.started, -1),
  priority: (a, b) => compare(priorityRank(a), priorityRank(b)),
  owner: (a, b) => compare(a.owner, b.owner),
};

const sortItems = (items, sort) => [...items].sort((a, b) => SORTS[sort](a, b) || byUrgency(a, b));

function missingDetails(item) {
  const names = {
    missing_text: 'description', missing_owner: 'owner', missing_due_date: 'due date', low_confidence: 'human review',
  };
  const missing = validateCommitment(item.record, '')
    .filter((issue) => names[issue] && (issue !== 'low_confidence' || item.is_draft))
    .map((issue) => names[issue]);
  const list = missing.join(', ').replace(/, ([^,]*)$/, ' and $1') || 'human review';
  return list[0].toUpperCase() + list.slice(1);
}

function longDate(iso) {
  const [year, month, day] = iso.split('-').map(Number);
  return new Date(year, month - 1, day).toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' });
}

// Plain text for email or chat. Leaves out source quotes, confidence and audit details.
function followUpSummary(items, scope, today) {
  const inStatus = (status) => sortItems(items.filter((item) => item.status === status), 'urgent');
  const section = (title, list, details) => (list.length
    ? ['', title, ...list.flatMap((item, index) => ['', `${index + 1}. ${item.text}`, ...details(item).map((line) => `   ${line}`)])]
    : []);
  const details = (item) => [
    `Owner: ${item.owner}`,
    `Due: ${item.due_date ? longDate(item.due_date) : 'No date'}`,
    ...(item.priority ? [`Priority: ${item.priority[0].toUpperCase()}${item.priority.slice(1)}`] : []),
    `Meeting: ${item.meeting_title}`,
    ...(item.signals.blocked ? [`Blocked by: ${item.record.blocker.reason}`] : []),
  ];
  return [
    'MEETING FOLLOW-UP SUMMARY',
    `As of ${longDate(today)}`,
    ...(scope ? [`Showing only: ${scope}`] : []),
    '',
    ...['open', 'overdue', 'attention', 'completed'].map((status) =>
      `${status === 'attention' ? 'Needs attention' : STATUS_LABELS[status]}: ${inStatus(status).length}`),
    ...section('OVERDUE ACTIONS', inStatus('overdue'), (item) =>
      [...details(item), `Overdue by: ${item.days_overdue} ${item.days_overdue === 1 ? 'day' : 'days'}`]),
    ...section('UPCOMING ACTIONS', inStatus('open'), details),
    ...section('NEEDS ATTENTION', inStatus('attention'), (item) =>
      [`Missing: ${missingDetails(item)}`, `Meeting: ${item.meeting_title}`]),
    '',
    'Generated by Handoff',
  ].join('\n');
}
