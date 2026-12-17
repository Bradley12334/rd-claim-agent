// Unit tests for src/lib/assessments.js. Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  EXPORT_FORMAT,
  assessmentForAgent,
  assessmentKey,
  assessmentPrefix,
  buildAssessmentExport,
  buildAssessmentRecord,
  buildDecisionRecord,
  buildOverviewRows,
  byEpicKey,
  cleanLines,
  currentDecision,
  decisionKey,
  labelCounts,
  missingTests,
  normaliseAssessment,
  normaliseConfidence,
  normaliseLabel,
  oneLine,
  parseIssueLabels,
  parseTests,
  readDecision,
  splitWarnings,
} from '../src/lib/assessments.js';

const CHILDREN = ['ABC-2', 'ABC-3', 'ABC-4'];
const label = (key, extra = {}) => ({ key, label: 'direct', reason: 'Tested an approach against the target', confidence: 'high', ...extra });

test('normaliseAssessment accepts the ways a model writes the three answers', () => {
  assert.equal(normaliseAssessment('matches'), 'matches');
  assert.equal(normaliseAssessment('Matches the tests.'), 'matches');
  assert.equal(normaliseAssessment(' does not match '), 'does not match');
  assert.equal(normaliseAssessment("Doesn't match"), 'does not match');
  assert.equal(normaliseAssessment('doesn’t match the tests'), 'does not match');
  assert.equal(normaliseAssessment('"Unclear"'), 'unclear');
  assert.equal(normaliseAssessment('qualifies'), null);
  assert.equal(normaliseAssessment('matches partly'), null);
  assert.equal(normaliseAssessment(undefined), null);
});

test('normaliseLabel and normaliseConfidence', () => {
  assert.equal(normaliseLabel('Direct'), 'direct');
  assert.equal(normaliseLabel('QIA'), 'indirect');
  assert.equal(normaliseLabel('qualifying indirect activity'), 'indirect');
  assert.equal(normaliseLabel('none'), 'none');
  assert.equal(normaliseLabel('Not R&D'), 'none');
  assert.equal(normaliseLabel('maybe'), null);
  assert.equal(normaliseConfidence('High'), 'high');
  assert.equal(normaliseConfidence('med'), 'medium');
  assert.equal(normaliseConfidence('very high'), null);
});

test('oneLine and cleanLines tidy text and cut it to a limit', () => {
  assert.equal(oneLine('  a\n b   c ', 50), 'a b c');
  assert.equal(oneLine('abcdefghij', 5), 'abcd…');
  assert.equal(oneLine(42, 5), '');
  assert.equal(cleanLines(' Advance: met. \n\n  Uncertainty:   met.\r\nResolution: met. ', 500), 'Advance: met.\nUncertainty: met.\nResolution: met.');
  assert.equal(cleanLines('abcdefghij', 5), 'abcd…');
  assert.equal(cleanLines(null, 5), '');
});

test('storage keys for a space never match a space whose key starts the same', () => {
  assert.equal(assessmentKey('ABC-1'), 'assessment:ABC-1');
  assert.equal(decisionKey('ABC-1'), 'decision:ABC-1');
  assert.equal(assessmentPrefix('AB'), 'assessment:AB-');
  assert.equal(assessmentKey('ABC-1').startsWith(assessmentPrefix('AB')), false);
  // Forge's key-value store allows letters, numbers, : . _ - # and spaces in keys.
  assert.match(assessmentKey('ABC_2-10'), /^[a-zA-Z0-9:._\s\-#]+$/);
});

test('parseIssueLabels accepts a JSON array, in a code fence or not, and keeps the child order', () => {
  const input = JSON.stringify([label('ABC-4', { label: 'none', confidence: 'Low' }), label('abc-2'), label('ABC-3', { label: 'QIA' })]);
  const result = parseIssueLabels('```json\n' + input + '\n```', { epicKey: 'ABC-1', childKeys: CHILDREN });
  assert.equal(result.ok, true);
  assert.deepEqual(result.labels.map((item) => [item.key, item.label, item.confidence]), [
    ['ABC-2', 'direct', 'high'],
    ['ABC-3', 'indirect', 'high'],
    ['ABC-4', 'none', 'low'],
  ]);
  assert.deepEqual(result.unlabelled, []);
  // An array (not text) and { labels: [...] } work too, and missing items are reported.
  const partial = parseIssueLabels({ labels: [label('ABC-3')] }, { epicKey: 'ABC-1', childKeys: CHILDREN });
  assert.deepEqual(partial.unlabelled, ['ABC-2', 'ABC-4']);
  assert.equal(parseIssueLabels([], { epicKey: 'ABC-1', childKeys: CHILDREN }).ok, true);
  // Single backticks, as inline code, are taken off too.
  const inline = parseIssueLabels('`' + JSON.stringify([label('ABC-2')]) + '`', { epicKey: 'ABC-1', childKeys: CHILDREN });
  assert.equal(inline.ok, true);
  assert.deepEqual(inline.labels.map((item) => item.key), ['ABC-2']);
});

test('parseIssueLabels refuses anything wrong, says what, and saves nothing', () => {
  const check = (input, pattern) => {
    const result = parseIssueLabels(input, { epicKey: 'ABC-1', childKeys: CHILDREN });
    assert.equal(result.ok, false);
    assert.match(result.error, /^Nothing was saved/);
    assert.match(result.error, pattern);
  };
  check('', /empty/);
  check('[{"key":"ABC-2",}]', /not valid JSON/);
  check('{"key":"ABC-2"}', /must be a JSON array/);
  check(['ABC-2'], /Entry 1 is not an object/);
  check([{ label: 'direct' }], /Entry 1 has no valid work item key/);
  check([label('ABC-2'), label('ABC-2')], /ABC-2 is listed more than once/);
  check([label('ABC-1')], /ABC-1 is the epic itself/);
  check([label('XYZ-9'), label('ABC-99')], /XYZ-9, ABC-99 are not work items of ABC-1\. Its work items are: ABC-2, ABC-3, ABC-4\./);
  check([label('ABC-2', { label: 'qualifies' })], /ABC-2: label must be direct, indirect or none/);
  check([label('ABC-2', { confidence: 'sure' })], /ABC-2: confidence must be high, medium or low/);
  check([label('ABC-2', { reason: '  ' })], /ABC-2: the reason is missing/);
  check(Array.from({ length: 501 }, (_, i) => label(`ABC-${i + 2}`)), /more than the 500 allowed/);
});

test('parseIssueLabels cuts long reasons to one line of 300 characters', () => {
  const result = parseIssueLabels([label('ABC-2', { reason: `Line one\nline two ${'x'.repeat(400)}` })], { epicKey: 'ABC-1', childKeys: CHILDREN });
  assert.equal(result.labels[0].reason.length, 300);
  assert.ok(result.labels[0].reason.startsWith('Line one line two'));
});

test('parseTests reads each test from the summary lines', () => {
  assert.deepEqual(parseTests('Advance: met. New capability.\nUncertainty: not met. Readily deducible.\nResolution: unclear.'), {
    advance: 'met',
    uncertainty: 'not met',
    resolution: 'unclear',
  });
  assert.deepEqual(parseTests('Advance test - partly met\nUncertainty = yes\nResolution: no'), {
    advance: 'unclear',
    uncertainty: 'met',
    resolution: 'not met',
  });
  // The first mention of a test wins; tests the summary doesn't state are null.
  assert.deepEqual(parseTests('Uncertainty: met. Later: uncertainty: not met.'), { advance: null, uncertainty: 'met', resolution: null });
  assert.deepEqual(parseTests(undefined), { advance: null, uncertainty: null, resolution: null });
});

test('parseTests also reads results written without a colon, but never prose', () => {
  assert.deepEqual(parseTests('Advance not met; layout work. Uncertainty not met; a user research question. Resolution not met; routine design.'), {
    advance: 'not met',
    uncertainty: 'not met',
    resolution: 'not met',
  });
  assert.deepEqual(parseTests('**Advance:** met\n**Uncertainty**: met\nResolution (unclear)'), { advance: 'met', uncertainty: 'met', resolution: 'unclear' });
  assert.deepEqual(parseTests('Advance: met. The uncertainty was no longer open after ABC-6.'), { advance: 'met', uncertainty: null, resolution: null });
});

test('missingTests names the tests a summary gives no result for', () => {
  assert.deepEqual(missingTests('Advance: met.\nUncertainty: met.\nResolution: met.'), []);
  assert.deepEqual(missingTests('Advance: met. The uncertainty was no longer open after ABC-6.'), ['Uncertainty', 'Resolution']);
  assert.deepEqual(missingTests(''), ['Advance', 'Uncertainty', 'Resolution']);
});

test('splitWarnings makes a list without bullets, numbers or "none"', () => {
  assert.deepEqual(splitWarnings('- Thin evidence.\n2. No design page\n\n• Hours outside the period'), ['Thin evidence.', 'No design page', 'Hours outside the period']);
  assert.deepEqual(splitWarnings('None'), []);
  assert.deepEqual(splitWarnings('- none.'), []);
  assert.deepEqual(splitWarnings(['One', ' ', 'Two']), ['One', 'Two']);
  assert.equal(splitWarnings(Array.from({ length: 30 }, (_, i) => `W${i}`).join('\n')).length, 20);
  assert.deepEqual(splitWarnings(undefined), []);
});

test('buildAssessmentRecord stores the checked inputs with who saved it and when', () => {
  const labels = [label('ABC-2'), label('ABC-3', { label: 'none' })];
  const record = buildAssessmentRecord({
    epic: { key: 'ABC-1', summary: 'A project', projectKey: 'ABC' },
    assessment: 'matches',
    testsSummary: 'Advance: met. A.\n\nUncertainty: met. B.\nResolution: met. C.',
    warnings: '- Thin evidence',
    labels,
    unlabelled: ['ABC-4'],
    savedBy: { accountId: 'acc-1', displayName: 'Sam' },
    savedAt: '2026-12-10T18:00:00.000Z',
  });
  assert.deepEqual(record, {
    version: 1,
    epicKey: 'ABC-1',
    projectKey: 'ABC',
    epicSummary: 'A project',
    assessment: 'matches',
    tests: { advance: 'met', uncertainty: 'met', resolution: 'met' },
    testsSummary: 'Advance: met. A.\nUncertainty: met. B.\nResolution: met. C.',
    warnings: ['Thin evidence'],
    issueLabels: labels,
    unlabelled: ['ABC-4'],
    savedBy: 'acc-1',
    savedAt: '2026-12-10T18:00:00.000Z',
  });
  // Only the account ID is kept, never the name.
  assert.equal('savedByName' in record, false);
  assert.deepEqual(labelCounts(labels), { direct: 1, indirect: 0, none: 1 });
});

test('readDecision: approve, or reject with a reason', () => {
  assert.deepEqual(readDecision({ decision: 'approve', reason: 'ignored' }), { ok: true, decision: 'approved', reason: '' });
  assert.deepEqual(readDecision({ decision: 'Rejected', reason: '  test  ' }), { ok: true, decision: 'rejected', reason: 'test' });
  assert.match(readDecision({ decision: 'reject', reason: ' ' }).error, /reason/);
  assert.match(readDecision({ decision: 'maybe' }).error, /approve or reject/);
  assert.equal(readDecision(undefined).ok, false);
});

test('a decision only counts for the assessment it was made on', () => {
  const record = { epicKey: 'ABC-1', savedAt: '2026-12-10T18:00:00.000Z', issueLabels: [] };
  const decision = buildDecisionRecord({
    epicKey: 'ABC-1',
    decision: 'approved',
    decidedBy: { accountId: 'acc-2', displayName: 'Alex' },
    decidedAt: '2026-12-11T09:00:00.000Z',
    assessmentSavedAt: record.savedAt,
  });
  assert.equal(decision.decidedBy, 'acc-2');
  assert.equal('decidedByName' in decision, false);
  assert.equal(currentDecision(record, decision), decision);
  assert.equal(currentDecision({ ...record, savedAt: '2026-12-12T00:00:00.000Z' }, decision), null);
  assert.equal(currentDecision(record, null), null);

  // Names come from Jira when the agent asks, by account ID.
  const names = { 'acc-1': 'Sam', 'acc-2': 'Alex' };
  assert.deepEqual(assessmentForAgent({ ...record, savedBy: 'acc-1' }, decision, names).decision, {
    decision: 'approved',
    reason: undefined,
    decidedBy: 'Alex',
    decidedAt: '2026-12-11T09:00:00.000Z',
  });
  assert.equal(assessmentForAgent({ ...record, savedBy: 'acc-1' }, decision, names).savedBy, 'Sam');
  // No name from Jira: a name an older version stored, then 'unknown'.
  assert.equal(assessmentForAgent(record, { ...decision, decidedByName: 'Old name' }).decision.decidedBy, 'Old name');
  assert.equal(assessmentForAgent({ ...record, savedBy: 'acc-9' }, decision).savedBy, 'unknown');
  assert.equal(assessmentForAgent(record, decision).decision.decidedBy, 'unknown');
  assert.equal(assessmentForAgent({ ...record, savedAt: 'later' }, decision).decision, 'No decision yet');
});

test('buildOverviewRows joins projects, work items, assessments and decisions', () => {
  const projects = [
    { key: 'ABC-1', summary: 'One', hoursInPeriod: 10, confluencePages: [] },
    { key: 'ABC-5', summary: 'Two', hoursInPeriod: 2, confluencePages: [] },
  ];
  const child = (key, parent) => ({ key, fields: { parent: { key: parent }, summary: `Item ${key}`, issuetype: { name: 'Task' }, status: { name: 'Done' } } });
  const children = [child('ABC-2', 'ABC-1'), child('ABC-3', 'ABC-1'), child('ABC-6', 'ABC-5'), { key: 'ABC-9', fields: {} }];
  const record = {
    epicKey: 'ABC-1',
    assessment: 'unclear',
    tests: { advance: 'met', uncertainty: 'unclear', resolution: null },
    testsSummary: 'Advance: met.',
    warnings: ['Thin evidence'],
    issueLabels: [label('ABC-2', { label: 'indirect', confidence: 'medium' })],
    unlabelled: ['ABC-3'],
    savedBy: 'acc-1',
    savedByName: 'Sam',
    savedAt: 't1',
  };
  // savedByName is how records from older versions looked: the page gets the account ID only.
  const decisions = byEpicKey([{ epicKey: 'ABC-1', decision: 'rejected', reason: 'thin', assessmentSavedAt: 't1' }, { epicKey: 'ABC-5', decision: 'approved', assessmentSavedAt: 't0' }]);
  const rows = buildOverviewRows({ projects, children, records: byEpicKey([record]), decisions });

  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0].workItems, [
    { key: 'ABC-2', summary: 'Item ABC-2', type: 'Task', status: 'Done', label: 'indirect', reason: 'Tested an approach against the target', confidence: 'medium' },
    { key: 'ABC-3', summary: 'Item ABC-3', type: 'Task', status: 'Done', label: null, reason: null, confidence: null },
  ]);
  assert.equal(rows[0].assessment.value, 'unclear');
  assert.equal(rows[0].assessment.savedBy, 'acc-1');
  assert.equal('savedByName' in rows[0].assessment, false);
  assert.deepEqual(rows[0].assessment.labelCounts, { direct: 0, indirect: 1, none: 0 });
  assert.equal(rows[0].decision.decision, 'rejected');
  assert.equal(rows[0].hoursInPeriod, 10);
  // No assessment: no decision either, even if one is stored.
  assert.equal(rows[1].assessment, null);
  assert.equal(rows[1].decision, null);
  assert.equal(rows[1].workItems.length, 1);
});

test('buildAssessmentExport lists the saved assessments of visible epics, with labels and decisions but no people', () => {
  const epics = [
    { key: 'ABC-1', fields: { summary: 'One' } },
    { key: 'ABC-5', fields: { summary: 'Two' } },
    { key: 'ABC-9', fields: { summary: 'Three' } },
  ];
  const record = (epicKey, extra = {}) => ({
    version: 1,
    epicKey,
    projectKey: 'ABC',
    epicSummary: `Epic ${epicKey}`,
    assessment: 'matches',
    tests: { advance: 'met', uncertainty: 'met', resolution: 'unclear' },
    testsSummary: 'Advance: met.',
    warnings: [],
    issueLabels: [{ ...label('ABC-2'), extra: 'dropped' }],
    unlabelled: [],
    savedBy: 'acc-1',
    savedByName: 'Sam',
    savedAt: 't1',
    ...extra,
  });
  const records = byEpicKey([record('ABC-1'), record('ABC-5', { assessment: 'unclear', issueLabels: [], unlabelled: ['ABC-6'] })]);
  const decisions = byEpicKey([
    { epicKey: 'ABC-1', decision: 'rejected', reason: 'FL-7 is a load test', decidedByName: 'Alex', assessmentSavedAt: 't1' },
    { epicKey: 'ABC-5', decision: 'approved', assessmentSavedAt: 't0' },
  ]);
  const data = buildAssessmentExport({ projectKey: 'ABC', epics, records, decisions, exportedAt: '2026-12-17T18:00:00.000Z' });

  assert.equal(data.format, EXPORT_FORMAT);
  assert.equal(data.projectKey, 'ABC');
  assert.equal(data.exportedAt, '2026-12-17T18:00:00.000Z');
  assert.equal(data.savedCount, 2);
  assert.equal(data.labelCount, 1);
  assert.deepEqual(data.notAssessedYet, ['ABC-9']);
  assert.deepEqual(data.assessments[0], {
    epicKey: 'ABC-1',
    epicSummary: 'Epic ABC-1',
    assessment: 'matches',
    tests: { advance: 'met', uncertainty: 'met', resolution: 'unclear' },
    testsSummary: 'Advance: met.',
    warnings: [],
    issueLabels: [{ key: 'ABC-2', label: 'direct', confidence: 'high', reason: 'Tested an approach against the target' }],
    unlabelled: [],
    savedAt: 't1',
    decision: 'rejected',
    decisionReason: 'FL-7 is a load test',
  });
  // A decision made on an earlier assessment no longer applies.
  assert.equal(data.assessments[1].decision, 'No decision yet');
  assert.equal('decisionReason' in data.assessments[1], false);
  assert.deepEqual(data.assessments[1].unlabelled, ['ABC-6']);
  // No names or account ids anywhere.
  assert.doesNotMatch(JSON.stringify(data), /Sam|Alex|acc-1/);
});

test('buildAssessmentExport leaves out assessments of epics the user cannot see', () => {
  const records = byEpicKey([{ epicKey: 'ABC-20', assessment: 'matches', issueLabels: [], savedAt: 't1' }]);
  const data = buildAssessmentExport({ projectKey: 'ABC', epics: [{ key: 'ABC-1', fields: {} }], records, exportedAt: 'now' });
  assert.equal(data.savedCount, 0);
  assert.deepEqual(data.assessments, []);
  assert.deepEqual(data.notAssessedYet, ['ABC-1']);
});
