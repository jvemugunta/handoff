// Scores extracted commitments against the expected ones. Pure functions, no AI.
//
// Two separate comparisons are made:
// 1. matchCommitments, the main score: same owner and similar wording.
// 2. alignByContent, for field accuracy: similar wording only, so that a wrong owner
//    is counted as a wrong owner instead of dropping out of the owner score.
const SCORING_VERSION = '2';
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
function pairUp(expected, predicted, isAllowed) {
  const candidates = [];
  expected.forEach((want, i) => predicted.forEach((got, j) => {
    const overlap = textOverlap(want.text, got.text);
    if (overlap >= MIN_TEXT_OVERLAP && isAllowed(want, got)) candidates.push({ i, j, overlap });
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

const matchCommitments = (expected, predicted) =>
  pairUp(expected, predicted, (want, got) => ownersMatch(want.owner, got.owner));
const alignByContent = (expected, predicted) => pairUp(expected, predicted, () => true);

// Precision, recall and F1. Null when there is nothing to divide by.
function prf(matched, missed, extra) {
  const precision = matched + extra ? matched / (matched + extra) : null;
  const recall = matched + missed ? matched / (matched + missed) : null;
  const total = 2 * matched + missed + extra;
  return { precision, recall, f1: total ? (2 * matched) / total : null };
}

// Whitespace and curly quotes may differ. The words must be exact, so a paraphrase fails.
const quoteText = (text) => text.replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, ' ').trim();
const isGrounded = (quote, notes) => Boolean(quoteText(quote || '')) && quoteText(notes).includes(quoteText(quote));

// True or false for each field, or null when the case has no label for it
function checkFields({ expected, predicted }) {
  return {
    owner: ownersMatch(expected.owner, predicted.owner),
    due_date: expected.due_date === predicted.due_date,
    priority: expected.priority ? expected.priority === predicted.priority : null,
  };
}

// `maskedNotes` is what the model actually saw
function scoreCase({ expected, category = null, holdout = false, id, notes }, predicted, maskedNotes) {
  const main = matchCommitments(expected, predicted);
  const content = alignByContent(expected, predicted);
  const aligned = content.matched.map((pair) => ({ ...pair, checks: checkFields(pair) }));
  const unsupported = predicted.filter((item) => !isGrounded(item.source_quote, maskedNotes));
  const hasProblem = main.missed.length || main.extra.length || unsupported.length
    || aligned.some(({ checks }) => Object.values(checks).includes(false));
  const foundNothingRight = expected.length ? !main.matched.length : predicted.length > 0;
  return {
    id, category, holdout, notes, ...main, aligned,
    not_found: content.missed,
    unexpected: content.extra,
    unsupported,
    status: !hasProblem ? 'passed' : foundNothingRight ? 'failed' : 'partial',
  };
}

const tally = (list, isRight) => ({ right: list.filter(isRight).length, total: list.length });

// Every measure keeps its numerator and denominator. A total of 0 means "not measured".
function fieldMetrics(cases) {
  const aligned = cases.flatMap((item) => item.aligned);
  const notFound = cases.flatMap((item) => item.not_found);
  const predicted = cases.reduce((sum, item) => sum + item.aligned.length + item.unexpected.length, 0);
  const unsupported = cases.reduce((sum, item) => sum + item.unsupported.length, 0);
  const where = (test) => aligned.filter(({ expected }) => test(expected));
  const right = (field) => ({ checks }) => checks[field] === true;
  const withDate = where((item) => item.due_date);
  return {
    identification: { right: aligned.length, total: aligned.length + notFound.length },
    owner: tally(where((item) => item.owner), right('owner')),
    due_date: tally(withDate, right('due_date')),
    due_date_explicit: tally(withDate.filter(({ expected }) => expected.date_type === 'explicit'), right('due_date')),
    due_date_relative: tally(withDate.filter(({ expected }) => expected.date_type === 'relative'), right('due_date')),
    priority: tally(where((item) => item.priority), right('priority')),
    missing_owner: tally(where((item) => !item.owner), right('owner')),
    missing_due_date: tally(where((item) => !item.due_date), right('due_date')),
    source_quote: { right: predicted - unsupported, total: predicted },
  };
}

// Based on wording alone, so a wrong owner appears once, not as a miss plus an extra
function errorBreakdown(cases, failed) {
  const wrong = (field) => cases.reduce((sum, item) => sum + item.aligned.filter(({ checks }) => checks[field] === false).length, 0);
  const count = (key) => cases.reduce((sum, item) => sum + item[key].length, 0);
  return {
    missed: count('not_found'),
    unexpected: count('unexpected'),
    owner: wrong('owner'),
    due_date: wrong('due_date'),
    priority: wrong('priority'),
    source_quote: count('unsupported'),
    processing: failed,
  };
}

function summariseCases(results) {
  const scored = results.filter((result) => result.status !== 'error');
  const count = (list, key) => list.reduce((sum, item) => sum + item[key].length, 0);
  const scores = (list) => prf(count(list, 'matched'), count(list, 'missed'), count(list, 'extra'));
  const holdout = scored.filter((result) => result.holdout);
  return {
    ...scores(scored),
    matched: count(scored, 'matched'),
    missed: count(scored, 'missed'),
    extra: count(scored, 'extra'),
    fields: fieldMetrics(scored),
    errors: errorBreakdown(scored, results.length - scored.length),
    holdout: holdout.length ? { cases: holdout.length, ...scores(holdout) } : null,
  };
}

module.exports = {
  SCORING_VERSION, textOverlap, ownersMatch, matchCommitments, alignByContent, prf, isGrounded, scoreCase, summariseCases,
};
