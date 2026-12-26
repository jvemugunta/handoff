const { extractCommitments } = require('./extract.js');
const cases = require('../eval/cases.json');

const CONCURRENCY = 5;
const MIN_TEXT_OVERLAP = 0.5;

const STOPWORDS = new Set(('a an the to of for and or in on at by with from about into it its is be this that '
  + 'their them they our we you your his her so as up').split(' '));

function words(text) {
  return text.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').match(/[a-z0-9]+/g) || [];
}

// Content words with common endings removed, so "mockups" matches "mockup"
function contentWords(text) {
  return new Set(words(text).filter((word) => !STOPWORDS.has(word)).map((word) => {
    const stem = word.replace(/(ing|ed|es|s)$/, '');
    return (stem.length >= 3 ? stem : word).replace(/e$/, '');
  }));
}

// Dice score: 1 when both texts use the same content words, 0 when they share none
function textOverlap(a, b) {
  const first = contentWords(a);
  const second = contentWords(b);
  if (!first.size || !second.size) return 0;
  const shared = [...first].filter((word) => second.has(word)).length;
  return (2 * shared) / (first.size + second.size);
}

// "Ingrid" matches "Ingrid Berg", and a missing owner only matches a missing owner
function ownersMatch(a, b) {
  if (!a || !b) return !a && !b;
  const [shorter, longer] = [words(a), words(b)].sort((x, y) => x.length - y.length);
  return shorter.length > 0 && shorter.every((word) => longer.includes(word));
}

// Pairs each prediction with at most one expected commitment, best overlap first
function matchCommitments(expected, predicted) {
  const candidates = [];
  expected.forEach((want, i) => predicted.forEach((got, j) => {
    const overlap = textOverlap(want.text, got.text);
    if (ownersMatch(want.owner, got.owner) && overlap >= MIN_TEXT_OVERLAP) candidates.push({ i, j, overlap });
  }));
  candidates.sort((a, b) => b.overlap - a.overlap);

  const usedExpected = new Set();
  const usedPredicted = new Set();
  const matched = [];
  for (const { i, j } of candidates) {
    if (usedExpected.has(i) || usedPredicted.has(j)) continue;
    usedExpected.add(i);
    usedPredicted.add(j);
    matched.push({ expected: expected[i], predicted: predicted[j] });
  }
  return {
    matched,
    missed: expected.filter((_, i) => !usedExpected.has(i)),
    extra: predicted.filter((_, j) => !usedPredicted.has(j)),
  };
}

async function runCase({ id, notes, meeting_date: meetingDate, expected }) {
  try {
    const result = await extractCommitments(notes, meetingDate);
    return { id, notes, ...matchCommitments(expected, result.commitments), result };
  } catch (error) {
    return { id, notes, error };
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

function summarise(results) {
  const scored = results.filter((result) => !result.error);
  const sum = (pick) => scored.reduce((total, result) => total + pick(result), 0);
  const matched = sum((r) => r.matched.length);
  const missed = sum((r) => r.missed.length);
  const extra = sum((r) => r.extra.length);
  const precision = matched + extra ? matched / (matched + extra) : 0;
  const recall = matched + missed ? matched / (matched + missed) : 0;
  return {
    precision,
    recall,
    f1: precision + recall ? (2 * precision * recall) / (precision + recall) : 0,
    matched,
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
    cases: results.map((r) => (r.error
      ? { id: r.id, notes: r.notes, error: r.error.message }
      : { id: r.id, notes: r.notes, matched: r.matched, missed: r.missed, extra: r.extra })),
  };
}

// Each eval costs money, so it stays off unless the server switches it on
const isEnabled = () => process.env.EVAL_ENABLED === 'true';

module.exports = async function handler(req, res) {
  if (req.method === 'GET') {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(200).json({ enabled: isEnabled() });
  }
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST');
    return res.status(405).json({ error: 'Use GET or POST.' });
  }
  if (!isEnabled()) return res.status(403).json({ error: 'The eval is switched off on this site.' });

  const results = await runAll();
  if (results.every((result) => result.error)) {
    const { error } = results[0];
    console.error('Every eval case failed:', error);
    return res.status(error.status || 500).json({
      error: error.status ? error.message : 'The eval could not run. Please try again.',
    });
  }
  return res.status(200).json(summarise(results));
};
module.exports.matchCommitments = matchCommitments;
