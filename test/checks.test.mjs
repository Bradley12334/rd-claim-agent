// Unit tests for src/checks.js, the rule-based checks. Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CHECKS, dayRange, findPhrase, longDay, normaliseForMatch, runChecks, textsOf } from '../src/checks.js';

const adf = (text) => ({ type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });
const log = (day, hours) => ({ started: `${day}T09:00:00.000+0000`, timeSpentSeconds: hours * 3600 });
const issue = (key, { summary = `Work item ${key}`, description = '', comments = [], labels = [], worklogs = [] } = {}) => ({
  key,
  fields: {
    summary,
    description: description ? adf(description) : null,
    comment: { comments: comments.map((text) => ({ body: adf(text) })) },
    labels,
    worklog: { worklogs },
  },
});
const period = { start: '2025-01-01', end: '2025-12-31' };
const byId = (result) => Object.fromEntries(result.checks.map((check) => [check.id, check]));

test('findPhrase ignores case and curly apostrophes, and starts at a word', () => {
  assert.equal(normaliseForMatch('What  We DON’T know'), "what we don't know");
  assert.equal(findPhrase('What We Don’t Know\nyet', ["what we don't know"]).phrase, "what we don't know");
  assert.equal(findPhrase('It sparked interest', ['parked']), null);
  assert.equal(findPhrase('Work parked until March.', ['parked']).phrase, 'parked');
  assert.equal(findPhrase('Accuracy was too slow to check', ['below target', 'too slow']).phrase, 'too slow');
  // The phrase that appears first in the text wins, whatever its place in the list.
  assert.equal(findPhrase('It did not work, so we abandoned it.', ['abandoned', 'did not work']).phrase, 'did not work');
  assert.equal(findPhrase('Results remain uncertainties', ['uncertain']).phrase, 'uncertain');
  const long = `${'a'.repeat(100)} the hypothesis held ${'b'.repeat(100)}`;
  const found = findPhrase(long, ['hypothesis']);
  assert.match(found.excerpt, /^….*the hypothesis held.*…$/);
  assert.ok(found.excerpt.length < 140);
});

test('textsOf searches the epic, then its work items, then linked pages', () => {
  const texts = textsOf({
    epic: issue('FL-1', { summary: 'Epic', description: 'Epic text', comments: ['Epic comment'] }),
    children: [issue('FL-2', { description: 'Item text', comments: ['Item comment'] })],
    pages: [{ title: 'Design', storage: '<p>Page text</p>' }, { title: 'Private', error: 'forbidden' }],
  });
  assert.deepEqual(
    texts.map((entry) => entry.where),
    ['the summary of FL-1', 'the description of FL-1', 'a comment on FL-1', 'the summary of FL-2', 'the description of FL-2', 'a comment on FL-2', 'the Confluence page "Design"']
  );
});

test('a well recorded project passes every check', () => {
  const result = runChecks({
    epic: issue('FL-1', { description: 'Categorise transactions in real time.', worklogs: [log('2025-02-01', 1)] }),
    children: [
      issue('FL-2', { comments: ['The rules engine did not work on truncated text.'], labels: ['rnd'], worklogs: [log('2025-03-03', 7.5)] }),
      issue('FL-3', { worklogs: [log('2025-12-31', 2)] }),
    ],
    pages: [{ title: 'Design: categorisation', url: 'https://x/wiki/1', storage: '<h2>What we don’t know</h2><p>Whether 95% is possible.</p>' }],
    period,
  });
  assert.equal(result.epicKey, 'FL-1');
  assert.equal(result.warnings, 0);
  assert.deepEqual(result.checks.map((check) => check.name), CHECKS.map((check) => check.name));
  const checks = byId(result);
  assert.equal(checks.page.reason, '1 page linked: Design: categorisation.');
  assert.equal(checks.uncertainty.reason, 'Found "what we don\'t know" in the Confluence page "Design: categorisation".');
  assert.equal(checks.failedApproach.phrase, 'did not work');
  assert.equal(checks.failedApproach.where, 'a comment on FL-2');
  assert.equal(checks.hours.reason, 'All 10.5 h were logged inside the claim period.');
  assert.equal(checks.rndLabels.reason, 'FL-2 is labelled rnd, and the records name an uncertainty or a failed approach.');
});

test('hours before and after the claim period are reported with their dates', () => {
  const result = runChecks({
    epic: issue('FL-10'),
    children: [issue('FL-11', { worklogs: [log('2024-11-04', 4), log('2024-11-14', 4), log('2025-05-01', 10), log('2026-01-05', 6)] })],
    pages: [],
    period,
  });
  const { hours } = byId(result);
  assert.equal(hours.passed, false);
  assert.equal(
    hours.reason,
    'Logged outside the claim period: 8 h before it (4 to 14 November 2024) and 6 h after it (5 January 2026). Only hours inside the period count.'
  );
  assert.deepEqual(hours.before, { hours: 8, first: '2024-11-04', last: '2024-11-14' });
  assert.equal(hours.after.hours, 6);
});

test('rnd labels with no uncertainty and no failed approach get a warning', () => {
  const children = ['FL-25', 'FL-26', 'FL-27', 'FL-28', 'FL-29'].map((key) =>
    issue(key, { description: 'Move the service to the managed cluster.', labels: ['RND'], worklogs: [log('2025-06-01', 3)] })
  );
  const result = runChecks({ epic: issue('FL-24', { labels: ['rnd'] }), children, pages: [{ title: 'Runbook', error: 'forbidden' }], period });
  const checks = byId(result);
  assert.equal(result.warnings, 3);
  assert.equal(checks.page.passed, true);
  assert.match(checks.page.reason, /The checks couldn't read Runbook: check that it still exists and you can open it, or remove the link from the epic\./);
  assert.equal(checks.uncertainty.passed, false);
  assert.equal(checks.failedApproach.passed, false);
  assert.equal(checks.rndLabels.passed, false);
  assert.equal(checks.rndLabels.reason, 'FL-24, FL-25, FL-26, FL-27 and 2 more are labelled rnd, but the records name no uncertainty and no failed approach.');
  assert.deepEqual(checks.rndLabels.keys, ['FL-24', 'FL-25', 'FL-26', 'FL-27', 'FL-28', 'FL-29']);
});

test('no linked page and no hours', () => {
  const result = runChecks({ epic: issue('FL-46'), children: [], pages: [], period });
  const checks = byId(result);
  assert.equal(checks.page.reason, 'No Confluence page is linked to the epic.');
  assert.equal(checks.hours.passed, true);
  assert.equal(checks.hours.reason, 'No hours are logged.');
  assert.equal(checks.rndLabels.reason, 'No work item is labelled rnd.');
  assert.equal(result.warnings, 3);
});

test('dates in words', () => {
  assert.equal(longDay('2024-11-04'), '4 November 2024');
  assert.equal(dayRange('2024-11-04', '2024-11-04'), '4 November 2024');
  assert.equal(dayRange('2024-10-28', '2024-11-03'), '28 October to 3 November 2024');
  assert.equal(dayRange('2025-12-30', '2026-01-02'), '30 December 2025 to 2 January 2026');
});
