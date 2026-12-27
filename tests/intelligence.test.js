// Free, offline tests: node --test tests/*.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

// The browser files share one global scope, so load them the same way here
const browser = vm.runInNewContext(`
  function todayIso(now = new Date()) {
    const pad = (n) => String(n).padStart(2, '0');
    return now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate());
  }
  ${['validation.js', 'ledger-logic.js', 'commitment-intelligence.js', 'samples.js'].map(read).join('\n')}
  ({ matchWords, similarity, samePerson, findCandidates, fallbackMatches, effectiveChanges, relationshipFor, snapshot,
     applyChanges, createdEvent, historySignals, signalCounts, notesFingerprint, buildLedgerItems, MATCHING,
     demoMeetings: typeof demoMeetings === 'function' ? demoMeetings : null })
`, { console });
const plain = (value) => JSON.parse(JSON.stringify(value));

const { validateEntries, reconcile } = require('../api/reconcile.js');
const { score, summarise } = require('../api/reconcile-eval.js');
const cases = require('../eval/reconciliation-cases.json');

const meeting = (n, extra = {}) => ({ id: `m${n}`, title: `Meeting ${n}`, date: `2027-01-0${n}`, fingerprint: `f${n}`, ...extra });
const record = (extra = {}) => ({
  id: 'c1', meeting_id: 'm1', text: 'Submit revised financial budget', owner: 'Priya', due_date: '2027-01-15',
  priority: 'medium', confidence: 90, status: 'open', created_at: '2027-01-01T12:00:00Z', done_at: null, ...extra,
});
const context = (id, n = 2) => ({ id, now: '2027-01-10T12:00:00.000Z', meeting: meeting(n), source_quote: 'q', match_confidence: 90 });

test('text is normalised and similar verbs match', () => {
  assert.deepEqual([...browser.matchWords('Submitted the  Budgets!').keys()], [...browser.matchWords('send budget').keys()]);
  assert.ok(browser.similarity('Submit revised financial budget', 'Priya will send the revised financial budget by January 15.') > 0.9);
});

test('a shared verb, owner or date alone is not a match', () => {
  assert.equal(browser.similarity('Submit the budget', 'Priya will submit the roadmap by Friday'), 0);
  assert.equal(browser.similarity('Priya budget', 'Priya roadmap', { ignore: ['priya'] }), 0);
});

test('periods, versions, environments and occurrences count against a match', () => {
  for (const [a, b] of [
    ['Submit Q1 budget', 'Submit Q2 budget'],
    ['Fix production authentication', 'Fix staging authentication'],
    ['Release v2.1 notes', 'Release v2.2 notes'],
    ['Submit the weekly status report for January 8', 'Submit the weekly status report for January 15'],
  ]) assert.ok(browser.similarity(a, b, { bothAreTexts: true }) <= browser.MATCHING.conflictPenalty, `${a} / ${b}`);
});

test('candidates are ranked, limited, and demo items stay separate', () => {
  const records = [
    record({ id: 'other', text: 'Book the summit venue' }), record({ id: 'demo', demo_id: 'd1' }), record(), null, { id: 'broken' },
    ...Array.from({ length: 20 }, (_, i) => record({ id: `b${i}`, text: `Archive the financial folder ${i}` })),
  ];
  const input = { notes: 'Priya will send the revised financial budget.', items: [], records, meetings: [] };
  const real = browser.findCandidates({ ...input, meeting: meeting(2) });
  assert.equal(real[0].record.id, 'c1');
  assert.ok(real.length <= 10 && !real.some(({ record: { id } }) => id === 'demo' || id === 'other'));
  assert.deepEqual(plain(browser.findCandidates({ ...input, meeting: meeting(2, { demo_id: 'd1' }) }).map((c) => c.record.id)), ['demo']);
});

test('every eval case that has an answer gets shortlisted', () => {
  for (const { id, notes, commitments, candidates, expected } of cases) {
    const found = browser.findCandidates({ notes, items: commitments, records: candidates, meetings: [], meeting: meeting(2) }).map((c) => c.record.id);
    for (const want of expected.flatMap((e) => e.candidate_ids)) assert.ok(found.includes(want), `${id}: ${want}`);
  }
});

test('fallback offers close wording only and proposes no change', () => {
  const candidates = [{ record: record() }, { record: record({ id: 'c2', text: 'Book the summit venue' }) }];
  const matches = plain(browser.fallbackMatches([{ text: 'Send the revised financial budget' }, { text: 'Hire a designer' }], candidates));
  assert.equal(matches.length, 1);
  assert.deepEqual([matches[0].candidate_ids, matches[0].new_index, matches[0].changes, matches[0].confidence], [['c1'], 0, {}, null]);
});

test('deadline changes: extension, acceleration, and extension count', () => {
  let item = browser.applyChanges(record(), { due_date: '2027-01-22' }, context('s1'));
  assert.equal(item.id, 'c1');
  assert.equal(item.due_date, '2027-01-22');
  assert.equal(item.created_at, record().created_at);
  item = browser.applyChanges(item, { due_date: '2027-01-20' }, context('s2', 3));
  assert.equal(browser.historySignals(item).extensions, 1);
  item = browser.applyChanges(item, { due_date: '2027-01-29' }, context('s3', 4));
  assert.deepEqual(plain(item.history.map((e) => e.type)), ['deadline_extended', 'deadline_moved_earlier', 'deadline_extended']);
  assert.deepEqual(plain(item.history[0].before), { due_date: '2027-01-15' });
  assert.equal(browser.historySignals(item).extensions, 2);
});

test('owner, blocker, completion and several changes at once', () => {
  let item = browser.applyChanges(record(), { owner: 'James', due_date: '2027-01-22', blocker: 'Legal' }, context('s1'));
  assert.deepEqual([item.owner, item.blocker.reason, item.history.length], ['James', 'Legal', 3]);
  assert.equal(browser.historySignals(item).blocked, true);
  item = browser.applyChanges(item, { blocker: null }, { id: 'x', now: '2027-01-11T12:00:00Z' });
  assert.equal(browser.historySignals(item).blocked, false);
  item = browser.applyChanges(item, { completed: { on: '2027-01-09' } }, context('s2', 3));
  assert.deepEqual([item.status, item.reported_done_on, item.done_at], ['done', '2027-01-09', '2027-01-10T12:00:00.000Z']);
  assert.equal(browser.applyChanges(record(), { completed: { on: null } }, context('s9')).reported_done_on, null);
});

test('approving twice, or processing the same notes twice, adds nothing', () => {
  const once = browser.applyChanges(record(), { due_date: '2027-01-22' }, context('s1'));
  assert.equal(browser.applyChanges(once, { due_date: '2027-01-22' }, context('s1')), once);
  const linked = browser.applyChanges(record(), {}, { ...context('s1'), linked_item: true });
  assert.equal(linked.history[0].type, 'discussed');
  assert.equal(browser.applyChanges(linked, {}, context('s2')), linked);
  assert.equal(browser.applyChanges(linked, {}, context('s3', 3)).history.length, 2);
  assert.equal(browser.notesFingerprint('A  note', '2027-01-01'), browser.notesFingerprint('a note ', '2027-01-01'));
  assert.notEqual(browser.notesFingerprint('a note', '2027-01-01'), browser.notesFingerprint('a note', '2027-01-08'));
});

test('a completed item stays completed unless reopening is explicit', () => {
  const done = record({ status: 'done', done_at: '2027-01-05T00:00:00Z' });
  assert.equal(browser.applyChanges(done, {}, context('s1')).status, 'done');
  const reopened = browser.applyChanges(done, { reopened: true }, context('s2'));
  assert.deepEqual([reopened.status, reopened.done_at], ['open', null]);
});

test('metrics count events and commitments separately, from history only', () => {
  let a = { ...record(), history: [browser.createdEvent(record(), meeting(1), '2027-01-01T12:00:00Z')] };
  a = browser.applyChanges(a, { due_date: '2027-01-22' }, { ...context('s1'), linked_item: true });
  a = browser.applyChanges(a, { due_date: '2027-01-29' }, { ...context('s2', 3), linked_item: true });
  const counts = plain(browser.signalCounts([a, record({ id: 'legacy' })]));
  assert.deepEqual(counts, { repeated: 1, linked: 2, extended: 2, extended_twice: 1, blocked: 0, reassigned: 0, completed_from_notes: 0 });
  assert.equal(browser.historySignals(a).meetings, 3);
  assert.equal(browser.historySignals(record()).meetings, 1);
});

test('snapshot notices any change to the values being reviewed', () => {
  assert.equal(browser.snapshot(record()), browser.snapshot(record({ history: [1] })));
  for (const change of [{ owner: 'A' }, { due_date: null }, { status: 'done' }, { blocker: { reason: 'x' } }]) {
    assert.notEqual(browser.snapshot(record()), browser.snapshot(record(change)));
  }
});

const entry = (extra = {}, changes = {}) => ({
  source_quote: 'I will deliver it by January 22.', new_ref: null, tracked_refs: ['T1'], relationship: 'DEADLINE_CHANGED',
  confidence: 90, explanation: 'x', uncertainty: null, ...extra,
  changes: { owner: null, due_date: null, priority: null, blocker: null, completed: false, completed_on: null, ...changes },
});
const input = {
  notes: 'Priya: I will deliver it by January 22.', meetingDate: '2027-01-11',
  commitments: [{ text: 'Deliver budget', source_quote: 'real quote' }], candidates: [record()],
};
const check = (...entries) => validateEntries({ entries }, input);

test('AI answers: unknown ids, invented quotes and bad values are rejected', () => {
  assert.equal(check(entry({}, { due_date: '2027-01-22' }))[0].relationship, 'DEADLINE_CHANGED');
  assert.equal(check(entry({ tracked_refs: ['T9'] }, { due_date: '2027-01-22' })).length, 0);
  assert.equal(check(entry({ tracked_refs: ['c1'] }, { due_date: '2027-01-22' })).length, 0);
  assert.equal(check(entry({ tracked_refs: ['T1', 'T7'] }, { due_date: '2027-01-22' })).length, 0);
  assert.equal(check(entry({ new_ref: 'N5' }, { due_date: '2027-01-22' })).length, 0);
  assert.equal(check(entry({ source_quote: 'Never said this' }, { due_date: '2027-01-22' })).length, 0);
  assert.equal(check(entry({}, { due_date: '2027-02-31' })).length, 0);
  assert.equal(check(entry({ new_ref: 'N1' }), entry({ new_ref: 'N1' })).length, 1);
  for (const bad of [null, {}, { entries: 'x' }, { entries: [null] }, { entries: [entry({ relationship: 'DELETE' })] }]) {
    assert.equal(validateEntries(bad, input), null);
  }
});

test('AI answers: labels follow the real changes, and unclear matches need a choice', () => {
  assert.equal(check(entry({ new_ref: 'N1' }, { due_date: '2027-01-15', owner: 'Priya Shah' }))[0].relationship, 'POSSIBLE_DUPLICATE');
  assert.equal(check(entry({}, { owner: 'James', due_date: '2027-01-22' }))[0].relationship, 'MULTIPLE_CHANGES');
  assert.equal(check(entry({ relationship: 'POSSIBLE_DUPLICATE' })).length, 0);
  assert.deepEqual(check(entry({}, { completed: true, completed_on: '2027-02-01' }))[0].changes, { completed: { on: null } });
  const two = validateEntries({ entries: [entry({ tracked_refs: ['T1', 'T2'] })] }, { ...input, candidates: [record(), record({ id: 'c2' })] });
  assert.deepEqual([two[0].relationship, two[0].candidate_ids], ['UNCERTAIN', ['c1', 'c2']]);
});

test('model requests are masked and bounded, and a timeout is a clean error', async (t) => {
  const { fetch } = globalThis;
  const key = process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY = 'test';
  t.after(() => {
    globalThis.fetch = fetch;
    if (key === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = key;
  });
  let sent = '';
  globalThis.fetch = async (url, options) => {
    sent = options.body;
    return { ok: true, json: async () => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: '{"entries":[]}' }], usage: { input_tokens: 10, output_tokens: 5 } }) };
  };
  await reconcile({ ...input, candidates: [record({ id: 'secret-id', text: 'Email bob@example.com on 555-010-1234', source_quote: 'private quote' })] });
  assert.ok(sent.includes('[EMAIL]') && sent.includes('[PHONE]'));
  assert.ok(!/bob@|secret-id|private quote/.test(sent));
  globalThis.fetch = async () => { throw Object.assign(new Error('t'), { name: 'TimeoutError' }); };
  await assert.rejects(reconcile(input), { status: 504 });
  t.mock.method(console, 'error', () => {});
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'not json' }], usage: {} }) });
  await assert.rejects(reconcile(input), { status: 502 });
});

test('matching eval scores hits, misses and false alarms', () => {
  const want = { candidate_ids: ['a'], relationship: 'DEADLINE_CHANGED', changes: { due_date: '2027-01-22' } };
  const result = { model: 'm', usage: { input_tokens: 1, output_tokens: 1 }, cost_usd: 0, latency_ms: 1 };
  const summary = summarise([
    { id: '1', ...score([want], [want]), result },
    { id: '2', ...score([want], []), result },
    { id: '3', ...score([], [want]), result },
  ]);
  assert.deepEqual([summary.precision, summary.recall, summary.matched, summary.missed, summary.extra, summary.field_accuracy], [0.5, 0.5, 1, 1, 1, 1]);
});
