/**
 * Scores the agent's saved assessments against the answer key, on your own
 * computer, so the answer key never goes near the demo site.
 *
 *   node scripts/eval.mjs eval/before.json
 *
 * eval/before.json holds the JSON from the Settings tab of the R&D claim
 * page: click Show saved assessments, copy the box and save it as a file.
 * The script reads three files from seed/:
 *
 *   answer-labels.json  the answer key: whether each project qualifies and a
 *                       label for each work item (never put it on the site)
 *   key-map.json        written by scripts/seed.mjs: the Jira key each ref got
 *   fernhill-labs.json  the sample data, for project and work item titles
 *
 * It prints how many project assessments agree with the answer key,
 * precision and recall on "counts toward the claim" over the clear-cut work
 * items, the borderline work items with the agent's labels and reasons, and
 * every miss. It saves the same report as Markdown next to the input file
 * (eval/before.json gives eval/before.md). The scoring itself is in
 * scripts/lib/score.mjs.
 *
 * Needs Node 22 or later and no packages.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readExport, renderReport, scoreAssessments, titlesFromSeed } from './lib/score.mjs';

const APP_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');
const SEED_DIR = join(APP_DIR, 'seed');

/** Reads a JSON file, or stops with a plain message saying what is wrong. */
function readJson(path, whatItIs) {
  if (!existsSync(path)) fail(`${relative(process.cwd(), path) || path} is missing. It should hold ${whatItIs}.`);
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (err) {
    return fail(`${relative(process.cwd(), path) || path} is not valid JSON (${err.message}).`);
  }
}

function fail(message) {
  console.error(message);
  process.exit(1);
}

function main() {
  const input = process.argv[2];
  if (!input) fail('Give the file with the saved assessments, like this: node scripts/eval.mjs eval/before.json');
  const inputPath = resolve(input);
  if (!existsSync(inputPath)) fail(`${input} is missing. Save the JSON from Show saved assessments on the Settings tab there first.`);

  const read = readExport(readFileSync(inputPath, 'utf8'));
  if (!read.ok) fail(read.error);

  const answers = readJson(join(SEED_DIR, 'answer-labels.json'), 'the answer key');
  const keyMap = readJson(
    join(SEED_DIR, 'key-map.json'),
    'the Jira key of each ref, which scripts/seed.mjs writes when it loads the sample data onto a site'
  );
  const seedData = existsSync(join(SEED_DIR, 'fernhill-labs.json')) ? readJson(join(SEED_DIR, 'fernhill-labs.json'), 'the sample data') : {};

  const score = scoreAssessments({ exported: read.exported, answers, keyMap, titles: titlesFromSeed(seedData) });
  const report = renderReport(score, { exported: read.exported, inputName: basename(inputPath), scoredAt: new Date().toISOString() });

  const reportPath = join(dirname(inputPath), `${basename(inputPath, extname(inputPath))}.md`);
  writeFileSync(reportPath, report);
  console.log(report);
  console.log(`Saved this report as ${relative(process.cwd(), reportPath) || reportPath}`);
}

main();
