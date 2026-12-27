// Cross-meeting intelligence: finds ledger commitments the new notes may be about, applies
// changes a person approved, and reads the history back. No page code and no AI calls here.
// api/reconcile.js uses some of this too, hence the exports at the end.

const MATCHING = {
  maxCandidates: 10, // the most ledger commitments ever sent to the AI
  minScore: 0.3, // share of a commitment's meaningful words that must appear in the notes
  fallbackScore: 0.6, // stricter, because without the AI nothing else checks the match
  verbWeight: 0.25, // "send" or "review" says little about which piece of work it is
  conflictPenalty: 0.4, // multiplier when Q1 meets Q2, or production meets staging
  ownerBonus: 0.1,
  sameMeetingBonus: 0.05,
};

// Verbs that often mean the same thing. Only a hint for finding candidates.
const VERB_GROUPS = [
  ['send', 'sent', 'submit', 'deliver', 'share', 'provide'],
  ['review', 'assess', 'evaluate', 'check'],
  ['prepare', 'draft', 'create', 'write', 'written', 'produce'],
  ['fix', 'resolve', 'remediate'],
  ['complete', 'finish', 'finalize', 'finalise', 'close', 'do', 'done'],
  ['schedule', 'arrange', 'book', 'organize', 'organise'],
];

const STOP_WORDS = new Set(('a an the to of for and or in on at by with from about into it its is are was were be been '
  + 'this that their them they our we you your his her he she i me my so as up will would can could should has have had '
  + 'not no but if until before after need needs still just also over take week day today tomorrow yesterday').split(' '));

// Details that make similar wording mean different work. Dates are only compared between
// commitment texts, because in a sentence they are usually the deadline.
const DISTINGUISHERS = [
  { pattern: /\b[qh][1-4]\b/g },
  { pattern: /\bv(?:ersion)? ?\d+(?:\.\d+)*/g, clean: (match) => match.replace(/[^\d.]/g, '') },
  { pattern: /\b(?:prod|production|staging|dev|development|uat|sandbox)\b/g, clean: (match) => match.replace(/uction$|elopment$/, '') },
  { pattern: /\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]* \d{1,2}\b/g, textOnly: true },
  { pattern: /\b20\d\d\b/g, textOnly: true },
];

function stem(word) {
  const base = word.replace(/(ing|ed|es|s)$/, '');
  return (base.length >= 3 ? base : word).replace(/([bdgmnprt])\1$/, '$1').replace(/e$/, '');
}

const VERBS = new Map(VERB_GROUPS.flatMap((group) => group.map((verb) => [stem(verb), stem(group[0])])));

const plainWords = (text) => String(text ?? '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
  .replace(/['’]s\b/g, '').match(/[a-z0-9]+/g) || [];

// Meaningful words and how much each one says about which commitment this is
function matchWords(text, ignore = []) {
  const skip = new Set(ignore);
  return new Map(plainWords(text).filter((word) => !STOP_WORDS.has(word) && !skip.has(word)).map((word) => {
    const base = stem(word);
    return VERBS.has(base) ? [VERBS.get(base), MATCHING.verbWeight] : [base, 1];
  }));
}

function hasConflict(a, b, bothAreTexts) {
  return DISTINGUISHERS.some(({ pattern, clean = (match) => match, textOnly }) => {
    if (textOnly && !bothAreTexts) return false;
    const [first, second] = [a, b].map((text) => new Set((text.toLowerCase().match(pattern) || []).map(clean)));
    return first.size > 0 && second.size > 0 && ![...first].some((value) => second.has(value));
  });
}

// How much of `text` (a tracked commitment) appears in `other`, from 0 to 1.
// Zero unless they share at least one word that isn't a generic verb.
function similarity(text, other, { ignore = [], bothAreTexts = false } = {}) {
  const wanted = matchWords(text, ignore);
  const found = matchWords(other, ignore);
  let total = 0;
  let shared = 0;
  let hasSubject = false;
  for (const [word, weight] of wanted) {
    total += weight;
    if (!found.has(word)) continue;
    shared += weight;
    if (weight === 1) hasSubject = true;
  }
  if (!hasSubject) return 0;
  return (shared / total) * (hasConflict(text, other, bothAreTexts) ? MATCHING.conflictPenalty : 1);
}

// "Priya" and "Priya Shah" are treated as the same person
function samePerson(a, b) {
  if (!a || !b) return !a && !b;
  const [shorter, longer] = [plainWords(a), plainWords(b)].sort((x, y) => x.length - y.length);
  return shorter.length > 0 && shorter.every((word) => longer.includes(word));
}

const usable = (record) => record && typeof record === 'object' && record.id && typeof record.text === 'string' && record.text.trim();

// The ledger commitments these notes may be about, best first. Demo and real items never mix.
function findCandidates({ notes, items, records, meetings, meeting }) {
  const sentences = notes.split(/(?<=[.!?])\s+|\n+/).filter((sentence) => sentence.trim());
  const titles = new Map(meetings.filter(Boolean).map(({ id, title }) => [id, title]));
  return records
    .filter((record) => usable(record) && (record.demo_id || null) === (meeting.demo_id || null))
    .map((record) => {
      const ignore = plainWords(record.owner);
      const best = Math.max(0,
        ...items.map((item) => similarity(record.text, item.text, { ignore, bothAreTexts: true })),
        ...sentences.map((sentence) => similarity(record.text, sentence, { ignore })));
      if (best < MATCHING.minScore) return null;
      const ownerNamed = ignore.length > 0 && plainWords(notes).includes(ignore[0]);
      return {
        record,
        score: best + (ownerNamed ? MATCHING.ownerBonus : 0)
          + (titles.get(record.meeting_id) === meeting.title ? MATCHING.sameMeetingBonus : 0),
      };
    })
    .filter(Boolean)
    .sort((a, b) => b.score - a.score || (a.record.status === 'done') - (b.record.status === 'done'))
    .slice(0, MATCHING.maxCandidates);
}

// Used when the AI comparison fails: close wording only, and never a proposed change
function fallbackMatches(items, candidates) {
  return items.flatMap((item, new_index) => {
    const candidate_ids = candidates
      .map(({ record }) => {
        const options = { ignore: plainWords(record.owner), bothAreTexts: true };
        return { id: record.id, score: Math.min(similarity(record.text, item.text, options), similarity(item.text, record.text, options)) };
      })
      .filter(({ score }) => score >= MATCHING.fallbackScore)
      .sort((a, b) => b.score - a.score).slice(0, 3).map(({ id }) => id);
    return candidate_ids.length ? [{
      candidate_ids, new_index, relationship: 'UNCERTAIN', changes: {}, confidence: null,
      explanation: '', uncertainty: null, source_quote: item.source_quote,
    }] : [];
  });
}

// Drops proposed values the commitment already has
function effectiveChanges(record, changes) {
  const result = {};
  if (changes.owner && !samePerson(changes.owner, record.owner)) result.owner = changes.owner;
  if (changes.due_date && changes.due_date !== record.due_date) result.due_date = changes.due_date;
  if (changes.priority && changes.priority !== record.priority) result.priority = changes.priority;
  if (changes.blocker && !record.blocker && !changes.completed) result.blocker = changes.blocker;
  if (changes.completed && record.status !== 'done') result.completed = changes.completed;
  return result;
}

const RELATIONSHIPS = {
  owner: 'OWNER_CHANGED', due_date: 'DEADLINE_CHANGED', priority: 'PRIORITY_CHANGED',
  blocker: 'BLOCKER_REPORTED', completed: 'COMPLETION_REPORTED',
};

function relationshipFor(changes) {
  const kinds = Object.keys(changes);
  if (!kinds.length) return 'POSSIBLE_DUPLICATE';
  return kinds.length > 1 ? 'MULTIPLE_CHANGES' : RELATIONSHIPS[kinds[0]];
}

/* Approved changes and history */

// What a suggestion was based on. If this differs at approval time, the person looks again.
function snapshot(record) {
  return JSON.stringify([record.text, record.owner, record.due_date, record.priority, record.status, record.blocker?.reason || null]);
}

function deadlineEvent(before, after) {
  if (!after) return 'deadline_removed';
  if (!before) return 'deadline_set';
  return after > before ? 'deadline_extended' : 'deadline_moved_earlier';
}

// Returns an updated copy of the record with one history event per change. `context` is
// { id, now, meeting, ... }: id is the suggestion's id, so applying it twice does nothing.
// meeting is null for changes made by hand in the ledger.
function applyChanges(record, changes, context) {
  const { id, now, meeting = null, source_quote = null, match_confidence = null, linked_item = false } = context;
  const history = Array.isArray(record.history) ? record.history : [];
  if (history.some((event) => event.change_id === id)) return record;

  const updated = { ...record };
  const events = [];
  const add = (type, before = {}, after = {}) => events.push({
    id: `${id}-${type}`, change_id: id, commitment_id: record.id, type, before, after,
    meeting_id: meeting?.id || null, meeting_title: meeting?.title || null, meeting_date: meeting?.date || null,
    notes_fingerprint: meeting?.fingerprint || null,
    source_quote, match_confidence, linked_item, human_approved: true, recorded_at: now,
  });
  const set = (key, type) => {
    if (!(key in changes) || changes[key] === record[key]) return;
    if (key === 'owner' && changes.owner?.toLowerCase() === record.owner?.toLowerCase()) return; // only capitals differ
    add(type, { [key]: record[key] ?? null }, { [key]: changes[key] });
    updated[key] = changes[key];
  };

  if (changes.reopened && record.status === 'done') {
    add('reopened');
    Object.assign(updated, { status: 'open', done_at: null, reported_done_on: null });
  }
  set('text', 'description_changed');
  set('owner', 'owner_changed');
  set('due_date', deadlineEvent(record.due_date, changes.due_date));
  if (updated.due_date && updated.no_due_date) updated.no_due_date = false;
  set('priority', 'priority_changed');
  if (changes.blocker) {
    add('blocked', {}, { blocker: changes.blocker });
    updated.blocker = { reason: changes.blocker, since: meeting?.date || todayIso(new Date(now)) };
  } else if (changes.blocker === null && record.blocker) {
    add('blocker_resolved', { blocker: record.blocker.reason });
    updated.blocker = null;
  }
  if (changes.completed && record.status !== 'done') {
    const reported_on = changes.completed.on || null;
    add('completed', {}, { reported_on });
    Object.assign(updated, { status: 'done', done_at: now, reported_done_on: reported_on });
  }
  if (!events.length && meeting) add('discussed');

  // The same notes processed twice must not add the same event twice
  const alreadyRecorded = (event) => event.notes_fingerprint && history.some((past) =>
    past.notes_fingerprint === event.notes_fingerprint && (event.type === 'discussed' || past.type === event.type));
  const fresh = events.filter((event) => !alreadyRecorded(event));
  if (!fresh.length) return record;
  updated.history = [...history, ...fresh];
  return updated;
}

function createdEvent(record, meeting, now) {
  const { text, owner, due_date, priority } = record;
  return {
    id: `${record.id}-created`, change_id: `${record.id}-created`, commitment_id: record.id, type: 'created',
    before: {}, after: { text, owner, due_date, priority },
    meeting_id: meeting.id, meeting_title: meeting.title, meeting_date: meeting.date,
    notes_fingerprint: meeting.fingerprint || null,
    source_quote: record.source_quote, match_confidence: null, linked_item: false, human_approved: true, recorded_at: now,
  };
}

const historyOf = (record) => (Array.isArray(record.history) ? record.history.filter(Boolean) : []);
const countEvents = (record, type) => historyOf(record).filter((event) => event.type === type).length;
const isLaterMeeting = (event) => event.type !== 'created' && Boolean(event.meeting_id);

// Everything the ledger badges, filters and metrics need, worked out from history
function historySignals(record) {
  const history = historyOf(record);
  const later = history.filter(isLaterMeeting);
  const meetings = new Set(history.filter((event) => event.meeting_id).map((event) => event.notes_fingerprint || event.meeting_id));
  if (!history.some((event) => event.type === 'created')) meetings.add('original');
  return {
    meetings: meetings.size,
    repeated: later.length > 0,
    links: new Set(later.filter((event) => event.linked_item).map((event) => event.change_id)).size,
    extensions: countEvents(record, 'deadline_extended'),
    owner_changes: countEvents(record, 'owner_changed'),
    blocked: Boolean(record.blocker) && record.status !== 'done',
    completed_from_notes: record.status === 'done' && history.findLast((event) => event.type === 'completed')?.meeting_id != null,
  };
}

const SIGNALS = {
  repeated: { label: 'Commitments recognized again', filter: 'Discussed again', test: (s) => s.repeated, count: (s) => Number(s.repeated), unit: 'commitment' },
  linked: { label: 'Duplicate entries avoided', filter: 'Duplicate avoided', test: (s) => s.links > 0, count: (s) => s.links, unit: 'link' },
  extended: { label: 'Deadline extensions', filter: 'Deadline extended', test: (s) => s.extensions > 0, count: (s) => s.extensions, unit: 'extension' },
  extended_twice: { label: 'Extended two or more times', filter: 'Extended two or more times', test: (s) => s.extensions > 1, count: (s) => Number(s.extensions > 1), unit: 'commitment' },
  blocked: { label: 'Currently blocked', filter: 'Blocked', test: (s) => s.blocked, count: (s) => Number(s.blocked), unit: 'commitment' },
  reassigned: { label: 'Ownership changes', filter: 'Ownership changed', test: (s) => s.owner_changes > 0, count: (s) => s.owner_changes, unit: 'change' },
  completed_from_notes: { label: 'Completions found in notes', filter: 'Completed from meeting notes', test: (s) => s.completed_from_notes, count: (s) => Number(s.completed_from_notes), unit: 'commitment' },
};

const signalCounts = (records) => Object.fromEntries(Object.entries(SIGNALS).map(([key, { count }]) =>
  [key, records.reduce((sum, record) => sum + count(historySignals(record)), 0)]));

// Recognises the same notes for the same meeting date without storing the notes
function notesFingerprint(notes, date) {
  let a = 0x811c9dc5;
  let b = 0x1b873593;
  for (const char of `${date}|${notes.toLowerCase().replace(/\s+/g, ' ').trim()}`) {
    const code = char.codePointAt(0);
    a = Math.imul(a ^ code, 0x01000193);
    b = Math.imul(b ^ code, 0x85ebca6b) ^ (b >>> 13);
  }
  return (a >>> 0).toString(36) + (b >>> 0).toString(36);
}

if (typeof module !== 'undefined') module.exports = { MATCHING, samePerson, effectiveChanges, relationshipFor };
