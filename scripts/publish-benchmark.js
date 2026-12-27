// Runs the live evals and writes the results visitors see as the "Published benchmark".
// This calls the paid API. Usage, from the project folder:
//   node --env-file=.env scripts/publish-benchmark.js                 all three datasets
//   node --env-file=.env scripts/publish-benchmark.js challenge       only that one
const fs = require('node:fs');
const path = require('node:path');
const { runExtractionEval } = require('../api/eval.js');
const { runMatchingEval } = require('../api/reconcile-eval.js');

const FILE = path.join(__dirname, '..', 'eval', 'benchmark-results.json');
const RUNNERS = {
  baseline: () => runExtractionEval('baseline'),
  challenge: () => runExtractionEval('challenge'),
  matching: runMatchingEval,
};

// Only complete runs are published, so a score never hides cases that failed to run
function addResult(published, summary) {
  if (summary.status !== 'complete') throw new Error(`${summary.dataset_name}: ${summary.cases_failed} cases failed, so nothing was published.`);
  return {
    schema_version: 1,
    results: [...(published?.results || []).filter((result) => result.dataset !== summary.dataset), summary],
  };
}

async function main() {
  const wanted = process.argv.slice(2);
  const datasets = wanted.length ? wanted : Object.keys(RUNNERS);
  const unknown = datasets.find((dataset) => !Object.hasOwn(RUNNERS, dataset));
  if (unknown) throw new Error(`Unknown dataset: ${unknown}`);
  let published = fs.existsSync(FILE) ? JSON.parse(fs.readFileSync(FILE, 'utf8')) : null;
  for (const dataset of datasets) {
    const { summary, error } = await RUNNERS[dataset]();
    if (error) throw error;
    published = addResult(published, summary);
    fs.writeFileSync(FILE, `${JSON.stringify(published, null, 1)}\n`);
    const percent = (value) => (value === null ? 'n/a' : `${(value * 100).toFixed(1)}%`);
    console.log(`${summary.dataset_name}: F1 ${percent(summary.f1)}, precision ${percent(summary.precision)}, recall ${percent(summary.recall)}, $${summary.cost_usd.toFixed(4)}`);
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { addResult };
