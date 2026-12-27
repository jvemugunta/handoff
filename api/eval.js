// Runs the live extractor on a fixed dataset and scores the answers. See lib/scoring.js.
const { extractCommitments, redact, PROMPT_VERSION } = require('./extract.js');
const { SCORING_VERSION, scoreCase, summariseCases } = require('../lib/scoring.js');
const { mapCases, describeRun, handleEval } = require('../lib/eval-run.js');

// The only datasets that can be run. Requests can't supply their own.
const DATASETS = {
  baseline: { name: 'Baseline', cases: require('../eval/cases.json') },
  challenge: { name: 'Challenge', cases: require('../eval/challenge-cases.json') },
};

async function runCase(testCase) {
  const { id, category = null, holdout = false, notes, meeting_date: meetingDate } = testCase;
  try {
    const call = await extractCommitments(notes, meetingDate);
    return { result: scoreCase(testCase, call.commitments, redact(notes)), call };
  } catch (error) {
    return { result: { id, category, holdout, notes, status: 'error', error: error.status ? error.message : 'Something went wrong.' }, error };
  }
}

async function runExtractionEval(dataset, extract = runCase) {
  const { name, cases } = DATASETS[dataset];
  const startedAt = Date.now();
  const runs = await mapCases(cases, extract);
  const calls = runs.filter((run) => run.call).map((run) => run.call);
  if (!calls.length) return { error: runs[0].error };
  const results = runs.map((run) => run.result);
  return {
    summary: {
      ...describeRun({
        dataset, name, cases, startedAt, promptVersion: PROMPT_VERSION, scoringVersion: SCORING_VERSION, calls, failed: runs.length - calls.length,
      }),
      ...summariseCases(results),
      cases: results,
    },
  };
}

module.exports = async function handler(req, res) {
  if (req.method === 'GET') {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(200).json({ enabled: process.env.EVAL_ENABLED === 'true' });
  }
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST');
    return res.status(405).json({ error: 'Use GET or POST.' });
  }
  let dataset;
  try {
    dataset = req.body?.dataset ?? 'baseline';
  } catch {
    dataset = null;
  }
  if (!Object.hasOwn(DATASETS, String(dataset))) return res.status(400).json({ error: 'Choose a known dataset.', code: 'validation_error' });
  return handleEval(req, res, dataset, () => runExtractionEval(dataset));
};
module.exports.runExtractionEval = runExtractionEval;
