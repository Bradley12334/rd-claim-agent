// Unit tests for scripts/lib/score.mjs, the scoring behind scripts/eval.mjs. Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { EXPORT_FORMAT } from '../src/lib/assessments.js';
import {
  EXPORT_FORMAT as SCRIPT_EXPORT_FORMAT,
  countsTowardClaim,
  percentText,
  projectRefOf,
  readExport,
  renderReport,
  scoreAssessments,
  titlesFromSeed,
} from '../scripts/lib/score.mjs';

/* A small answer key: P1 and P3 qualify, P2 doesn't. P1-4 is borderline. */
const ANSWERS = {
  projects: {
    P1: { qualifies: true, why: 'Real uncertainty.' },
    P2: { qualifies: false, why: 'Routine work.' },
    P3: { qualifies: true, why: 'Uncertain too.' },
  },
  issues: {
    'P1-1': { label: 'direct', borderline: false, why: 'An experiment.' },
    'P1-2': { label: 'none', borderline: false, why: 'Shipping it.' },
    'P1-3': { label: 'indirect', borderline: false, why: 'Builds the test set.' },
    'P1-4': { label: 'none', borderline: true, why: 'Could go either way.' },
    'P2-1': { label: 'none', borderline: false, why: 'Configuration.' },
    'P2-2': { label: 'direct', borderline: false, why: 'A real test.' },
    'P2-3': { label: 'none', borderline: false, why: 'A help page.' },
    'P3-1': { label: 'direct', borderline: false, why: 'An experiment.' },
  },
};
const KEY_MAP = {
  P1: 'AB-1', 'P1-1': 'AB-2', 'P1-2': 'AB-3', 'P1-3': 'AB-4', 'P1-4': 'AB-5',
  P2: 'AB-6', 'P2-1': 'AB-7', 'P2-2': 'AB-8', 'P2-3': 'AB-11',
  P3: 'AB-9', 'P3-1': 'AB-10',
};
const label = (key, value, extra = {}) => ({ key, label: value, confidence: 'high', reason: `Reason for ${key}`, ...extra });
/* P1 agrees; P2 is unclear; P3 has no saved assessment. */
const EXPORTED = {
  format: EXPORT_FORMAT,
  projectKey: 'AB',
  exportedAt: '2026-12-17T18:00:00.000Z',
  assessments: [
    {
      epicKey: 'AB-1',
      epicSummary: 'First project',
      assessment: 'matches',
      testsSummary: 'Advance: met.',
      issueLabels: [label('AB-2', 'direct'), label('AB-3', 'direct'), label('AB-4', 'direct'), label('AB-5', 'none', { confidence: 'medium' })],
      decision: 'approved',
    },
    {
      epicKey: 'AB-6',
      epicSummary: 'Second project',
      assessment: 'unclear',
      testsSummary: 'Advance: unclear.\nUncertainty: unclear.',
      issueLabels: [label('AB-7', 'none'), label('AB-8', 'none'), label('AB-99', 'direct')],
      decision: 'No decision yet',
    },
  ],
};
const TITLES = { P1: 'Categorisation', 'P1-2': 'Ship it', 'P3-1': 'Try a model' };

test('the script reads the format the Settings tab exports', () => {
  assert.equal(SCRIPT_EXPORT_FORMAT, EXPORT_FORMAT);
});

test('countsTowardClaim: direct and indirect count, none does not', () => {
  assert.equal(countsTowardClaim('direct'), true);
  assert.equal(countsTowardClaim('indirect'), true);
  assert.equal(countsTowardClaim('none'), false);
  assert.equal(countsTowardClaim(null), false);
});

test('projectRefOf finds the project of a work item ref', () => {
  assert.equal(projectRefOf('P1-6'), 'P1');
  assert.equal(projectRefOf('P12-3'), 'P12');
});

test('readExport takes the copied text or the object, and explains what is wrong', () => {
  assert.equal(readExport(JSON.stringify(EXPORTED)).ok, true);
  assert.equal(readExport({ assessments: [] }).ok, true);
  assert.match(readExport('{"assessments": [').error, /not valid JSON/);
  assert.match(readExport('{"saved": []}').error, /no "assessments" list/);
  assert.match(readExport({ format: 'something else', assessments: [] }).error, /says it is "something else"/);
});

test('titlesFromSeed reads project and work item titles from the sample data', () => {
  const data = { projects: [{ ref: 'P1', epic: { summary: 'One' }, issues: [{ ref: 'P1-1', summary: 'First' }] }] };
  assert.deepEqual(titlesFromSeed(data), { P1: 'One', 'P1-1': 'First' });
  assert.deepEqual(titlesFromSeed(undefined), {});
});

test('scoreAssessments: "unclear" and a missing assessment are project misses', () => {
  const score = scoreAssessments({ exported: EXPORTED, answers: ANSWERS, keyMap: KEY_MAP, titles: TITLES });
  assert.equal(score.projects.total, 3);
  assert.equal(score.projects.agree, 1);
  assert.deepEqual(
    score.misses.projects.map((row) => [row.ref, row.key, row.expected, row.agent]),
    [
      ['P2', 'AB-6', 'does not match', 'unclear'],
      ['P3', 'AB-9', 'matches', null],
    ]
  );
  assert.equal(score.projects.rows[0].title, 'Categorisation');
  assert.equal(score.projects.rows[1].title, 'Second project');
});

test('scoreAssessments: precision and recall on "counts toward the claim" over clear-cut work items', () => {
  const { workItems, misses, borderline, notInAnswerKey } = scoreAssessments({ exported: EXPORTED, answers: ANSWERS, keyMap: KEY_MAP, titles: TITLES });
  // P1-1 right (counts), P1-2 wrong (counted), P1-3 right (direct for indirect still counts),
  // P2-1 right (doesn't count), P2-2 wrong (not counted), P2-3 has no label, P3-1 has no assessment.
  assert.equal(workItems.clearCut, 7);
  assert.equal(workItems.borderline, 1);
  assert.deepEqual(
    { tp: workItems.tp, fp: workItems.fp, fn: workItems.fn, tn: workItems.tn, missing: workItems.missing },
    { tp: 2, fp: 2, fn: 2, tn: 1, missing: 2 }
  );
  assert.equal(workItems.precision, 0.5);
  assert.equal(workItems.recall, 0.5);
  assert.deepEqual(
    misses.workItems.map((row) => [row.ref, row.agent, row.missingWhy]),
    [
      ['P1-2', 'direct', null],
      ['P2-2', 'none', null],
      ['P2-3', null, 'the saved assessment has no label for it'],
      ['P3-1', null, 'no saved assessment of AB-9'],
    ]
  );
  assert.deepEqual(
    borderline.map((row) => [row.ref, row.key, row.expected, row.agent, row.confidence]),
    [['P1-4', 'AB-5', 'none', 'none', 'medium']]
  );
  assert.deepEqual(notInAnswerKey, ['AB-99']);
});

test('scoreAssessments: nothing to divide by gives null, shown as n/a', () => {
  const score = scoreAssessments({ exported: { assessments: [] }, answers: { projects: {}, issues: { 'P1-1': { label: 'none' } } }, keyMap: {} });
  assert.equal(score.workItems.precision, 0); // the missing label is a false positive
  assert.equal(score.workItems.recall, null);
  assert.equal(percentText(score.workItems.recall), 'n/a');
  assert.equal(percentText(2 / 3), '67%');
  assert.equal(score.misses.workItems[0].missingWhy, 'no Jira key for it in seed/key-map.json');
});

test('renderReport shows the three numbers, the borderline work items and every miss', () => {
  const score = scoreAssessments({ exported: EXPORTED, answers: ANSWERS, keyMap: KEY_MAP, titles: TITLES });
  const report = renderReport(score, { exported: EXPORTED, inputName: 'before.json', scoredAt: '2026-12-17T19:00:00.000Z' });
  assert.match(report, /^# Agent accuracy: before\.json/);
  assert.match(report, /Scored on 17 December 2026 against seed\/answer-labels\.json\. The assessments were saved in Jira space AB/);
  assert.match(report, /Project assessments that agree with the answer key: \*\*1 of 3\*\*/);
  assert.match(report, /Precision on "counts toward the claim": \*\*50%\*\* \(2 of the 4 work items the agent counted do count\)/);
  assert.match(report, /Recall on "counts toward the claim": \*\*50%\*\* \(the agent counted 2 of the 4 work items that count\)/);
  assert.match(report, /2 clear-cut work item\(s\) had no label, and each is scored as wrong\./);
  assert.match(report, /\| P2 \| AB-6 \| Second project \| does not match \| unclear \| \*\*no\*\* \|/);
  assert.match(report, /\| P3 \| AB-9 \|  \| matches \| no assessment \| \*\*no\*\* \|/);
  assert.match(report, /- \*\*P1-4 \(AB-5\)\*\*: agent none, medium confidence; answer key none\./);
  assert.match(report, /- \*\*P1-2 \(AB-3\)\*\* Ship it: answer key none, agent direct, high confidence\.\n  - Agent's reason: Reason for AB-3\n  - Answer key: Shipping it\./);
  assert.match(report, /- \*\*P3-1 \(AB-10\)\*\* Try a model: answer key direct, agent no label \(no saved assessment of AB-9\)\./);
  assert.match(report, /  - Agent's reason:\n    > Advance: unclear\.\n    > Uncertainty: unclear\./);
  assert.match(report, /answer key doesn't know, left out of the scores: AB-99\./);
});

test('the real answer key, labelled exactly as it says, scores 8 of 8 and 100%', () => {
  const answers = JSON.parse(readFileSync(new URL('../seed/answer-labels.json', import.meta.url), 'utf8'));
  // Give every ref a made-up Jira key, as the seed script would.
  const keyMap = Object.fromEntries([...Object.keys(answers.projects), ...Object.keys(answers.issues)].map((ref, index) => [ref, `T-${index + 1}`]));
  const exported = {
    assessments: Object.entries(answers.projects).map(([ref, project]) => ({
      epicKey: keyMap[ref],
      assessment: project.qualifies ? 'matches' : 'does not match',
      issueLabels: Object.entries(answers.issues)
        .filter(([issueRef]) => projectRefOf(issueRef) === ref)
        .map(([issueRef, issue]) => label(keyMap[issueRef], issue.label)),
    })),
  };
  const score = scoreAssessments({ exported, answers, keyMap });
  assert.equal(score.projects.agree, 8);
  assert.equal(score.projects.total, 8);
  assert.equal(score.workItems.clearCut, 37);
  assert.equal(score.workItems.borderline, 4);
  assert.deepEqual([score.workItems.tp, score.workItems.tn, score.workItems.fp, score.workItems.fn], [14, 23, 0, 0]);
  assert.equal(score.workItems.precision, 1);
  assert.equal(score.workItems.recall, 1);
  assert.deepEqual(score.borderline.map((row) => row.ref), ['P1-6', 'P2-4', 'P2-5', 'P5-3']);
});
