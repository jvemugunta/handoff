const { reconcile } = require('./reconcile.js');
const cases = require('../eval/reconciliation-cases.json');

const CONCURRENCY = 5;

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

async function runCase(testCase) {
  const { id, notes, meeting_date: meetingDate, commitments, candidates, expected } = testCase;
  const names = Object.fromEntries(candidates.map((candidate) => [candidate.id, candidate.text]));
  try {
    const result = await reconcile({ notes, meetingDate, commitments, candidates });
    return { id, notes, names, ...score(expected, result.matches), result };
  } catch (error) {
    return { id, notes, names, error };
  }
}

async function runAll() {
  const results = new Array(cases.length);
  let next = 0;
  await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
    while (next < cases.length) {
      const index = next++;
      results[index] = await runCase(cases[index]);
    }
  }));
  return results;
}

const ratio = (part, whole) => (whole ? part / whole : null);

function summarise(results) {
  const scored = results.filter((result) => !result.error);
  const sum = (pick) => scored.reduce((total, result) => total + pick(result), 0);
  const pairs = scored.flatMap((result) => result.matched);
  const missed = sum((r) => r.missed.length);
  const extra = sum((r) => r.extra.length);
  const precision = ratio(pairs.length, pairs.length + extra);
  const recall = ratio(pairs.length, pairs.length + missed);

  let fields = 0;
  let fieldsRight = 0;
  for (const { expected, predicted } of pairs) {
    for (const key of new Set([...Object.keys(expected.changes), ...Object.keys(predicted.changes)])) {
      fields += 1;
      if (fieldIsRight(key, expected.changes, predicted.changes)) fieldsRight += 1;
    }
  }
  return {
    precision,
    recall,
    f1: precision && recall ? (2 * precision * recall) / (precision + recall) : 0,
    selection_accuracy: ratio(pairs.filter((pair) => sameIds(pair.expected, pair.predicted)).length, pairs.length),
    relationship_accuracy: ratio(pairs.filter((pair) => pair.expected.relationship === pair.predicted.relationship).length, pairs.length),
    field_accuracy: ratio(fieldsRight, fields),
    matched: pairs.length,
    missed,
    extra,
    cases_total: results.length,
    cases_failed: results.length - scored.length,
    model: scored[0].result.model,
    usage: {
      input_tokens: sum((r) => r.result.usage.input_tokens),
      output_tokens: sum((r) => r.result.usage.output_tokens),
    },
    cost_usd: sum((r) => r.result.cost_usd),
    average_latency_ms: Math.round(sum((r) => r.result.latency_ms) / scored.length),
    cases: results.map(({ id, notes, names, error, matched, missed: notFound, extra: added }) => (error
      ? { id, notes, names, error: error.message }
      : { id, notes, names, matched, missed: notFound, extra: added })),
  };
}

// Shares the extraction eval's on/off switch. Never runs by itself.
module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Use POST.' });
  }
  if (process.env.EVAL_ENABLED !== 'true') return res.status(403).json({ error: 'The eval is switched off on this site.' });

  const results = await runAll();
  if (results.every((result) => result.error)) {
    const { error } = results[0];
    console.error('Every matching eval case failed:', error);
    return res.status(error.status || 500).json({ error: error.status ? error.message : 'Something went wrong. Please try again.' });
  }
  return res.status(200).json(summarise(results));
};
module.exports.score = score;
module.exports.summarise = summarise;
