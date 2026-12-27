const { reconcile, PROMPT_VERSION } = require('./reconcile.js');
const { prf } = require('../lib/scoring.js');
const { mapCases, describeRun, handleEval } = require('../lib/eval-run.js');
const cases = require('../eval/reconciliation-cases.json');

const SCORING_VERSION = '1';

const overlaps = (a, b) => a.candidate_ids.some((id) => b.candidate_ids.includes(id));
const sameIds = (a, b) => [...a.candidate_ids].sort().join() === [...b.candidate_ids].sort().join();

// The wording of a blocker can vary, so only its presence is scored
function fieldIsRight(key, expected, predicted) {
  if (!(key in expected) || !(key in predicted)) return false;
  if (key === 'blocker') return true;
  if (key === 'completed') return expected.completed.on === predicted.completed.on;
  return expected[key] === predicted[key];
}

// Pairs each prediction with at most one expected match about the same tracked commitment
function score(expected, predicted) {
  const unused = [...predicted];
  const matched = [];
  const missed = [];
  for (const want of expected) {
    const index = unused.findIndex((got) => overlaps(want, got));
    if (index === -1) missed.push(want);
    else matched.push({ expected: want, predicted: unused.splice(index, 1)[0] });
  }
  return { matched, missed, extra: unused };
}

function caseStatus({ matched, missed, extra }) {
  const isExact = ({ expected, predicted }) => expected.relationship === predicted.relationship && sameIds(expected, predicted)
    && [...new Set([...Object.keys(expected.changes), ...Object.keys(predicted.changes)])]
      .every((key) => fieldIsRight(key, expected.changes, predicted.changes));
  if (!missed.length && !extra.length && matched.every(isExact)) return 'passed';
  return matched.length ? 'partial' : 'failed';
}

async function runCase({ id, notes, meeting_date: meetingDate, commitments, candidates, expected }) {
  const names = Object.fromEntries(candidates.map((candidate) => [candidate.id, candidate.text]));
  try {
    const call = await reconcile({ notes, meetingDate, commitments, candidates });
    const scores = score(expected, call.matches);
    return { result: { id, notes, names, status: caseStatus(scores), ...scores }, call };
  } catch (error) {
    return { result: { id, notes, names, status: 'error', error: error.status ? error.message : 'Something went wrong.' }, error };
  }
}

const ratio = (part, whole) => (whole ? part / whole : null);

function summarise(results) {
  const scored = results.filter((result) => result.status !== 'error');
  const count = (key) => scored.reduce((total, result) => total + result[key].length, 0);
  const pairs = scored.flatMap((result) => result.matched);
  const missed = count('missed');
  const extra = count('extra');

  let fields = 0;
  let fieldsRight = 0;
  for (const { expected, predicted } of pairs) {
    for (const key of new Set([...Object.keys(expected.changes), ...Object.keys(predicted.changes)])) {
      fields += 1;
      if (fieldIsRight(key, expected.changes, predicted.changes)) fieldsRight += 1;
    }
  }
  return {
    ...prf(pairs.length, missed, extra),
    selection_accuracy: ratio(pairs.filter((pair) => sameIds(pair.expected, pair.predicted)).length, pairs.length),
    relationship_accuracy: ratio(pairs.filter((pair) => pair.expected.relationship === pair.predicted.relationship).length, pairs.length),
    field_accuracy: ratio(fieldsRight, fields),
    fields_right: fieldsRight,
    fields_total: fields,
    matched: pairs.length,
    missed,
    extra,
  };
}

async function runMatchingEval() {
  const startedAt = Date.now();
  const runs = await mapCases(cases, runCase);
  const calls = runs.filter((run) => run.call).map((run) => run.call);
  if (!calls.length) return { error: runs[0].error };
  const results = runs.map((run) => run.result);
  return {
    summary: {
      ...describeRun({
        dataset: 'matching', name: 'Cross-meeting', cases, startedAt, promptVersion: PROMPT_VERSION, scoringVersion: SCORING_VERSION, calls, failed: runs.length - calls.length,
      }),
      ...summarise(results),
      cases: results,
    },
  };
}

// Shares the extraction eval's on/off switch. Never runs by itself.
module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Use POST.' });
  }
  return handleEval(req, res, 'matching', runMatchingEval);
};
Object.assign(module.exports, { score, summarise, runMatchingEval });
