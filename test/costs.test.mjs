// Unit tests for src/costs.js, the cost rules. Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateCosts,
  chooseProjects,
  costInputsFromJira,
  costsForAgent,
  formatHours,
  formatPercent,
  formatPounds,
  hoursByPerson,
  rankProjects,
  reasonNotCounted,
} from '../src/costs.js';

/**
 * A project with one work item (key + 1) that logged `hours`, labelled
 * direct with high confidence and approved, unless the options say otherwise.
 */
function project(number, hours, options = {}) {
  const key = `P-${number}`;
  const item = `P-${number + 1}`;
  const {
    assessment = 'matches',
    decision = 'approved',
    label = 'direct',
    confidence = 'high',
    accountId = 'acc-a',
  } = options;
  return {
    key,
    summary: `Project ${number}`,
    assessment,
    decision,
    labels: [{ key: item, label, confidence }],
    hours: hours ? [{ key: item, accountId, hours }] : [],
  };
}

/** count projects of equal hours, numbered 100, 200, ... */
const equalProjects = (count, hours = 10) => Array.from({ length: count }, (_, i) => project((i + 1) * 100, hours));

test('Fernhill-like: 4 qualifying projects choose the 3 that cover at least half', () => {
  const result = calculateCosts({
    projects: [
      project(1, 170), // categorisation
      project(10, 140), // forecasting
      project(30, 80), // scam warnings
      project(40, 84), // benchmarks
      project(18, 102, { assessment: 'does not match' }),
    ],
    defaultRate: 45,
  });
  assert.deepEqual(
    result.projects.map((p) => [p.key, p.hoursHigh, p.costHighPence, p.chosen]),
    [
      ['P-1', 170, 765000, true],
      ['P-10', 140, 630000, true],
      ['P-40', 84, 378000, true],
      ['P-30', 80, 360000, false],
    ]
  );
  assert.equal(result.totals.hoursHigh, 474);
  assert.equal(formatPounds(result.totals.costHighPence), '£21,330');
  assert.deepEqual(result.chosen.keys, ['P-1', 'P-10', 'P-40']);
  assert.equal(formatPercent(result.chosen.shareHigh), '83%');
  assert.equal(result.rule.id, 'half');
  assert.match(result.rule.text, /With 4 qualifying projects \(4 to 10\)/);
  assert.deepEqual(result.notCounted.map((p) => [p.key, p.reason]), [['P-18', 'does not match']]);
  assert.deepEqual(result.warnings, []);
});

test('1 to 3 qualifying projects: all of them', () => {
  const three = calculateCosts({ projects: [project(1, 5), project(10, 50), project(20, 500)], defaultRate: 40 });
  assert.equal(three.rule.id, 'all');
  assert.deepEqual(three.chosen.keys, ['P-20', 'P-10', 'P-1']);
  assert.equal(three.chosen.shareHigh, 1);
  assert.match(three.rule.text, /With 3 qualifying projects, HMRC's guidance says to describe each one/);

  const one = calculateCosts({ projects: [project(1, 5)], defaultRate: 40 });
  assert.deepEqual(one.chosen.keys, ['P-1']);
  assert.match(one.rule.text, /With one qualifying project, HMRC's guidance says to describe it/);
});

test('4 to 10: at least 3 projects even when the largest alone covers half', () => {
  const result = calculateCosts({ projects: [project(1, 1000), ...equalProjects(9, 10)], defaultRate: 50 });
  assert.equal(result.projects.length, 10);
  assert.equal(result.chosen.keys.length, 3);
  assert.deepEqual(result.chosen.keys, ['P-1', 'P-100', 'P-200']);
  assert.equal(result.rule.id, 'half');
});

test('10 equal projects: the fewest that reach exactly half', () => {
  const result = calculateCosts({ projects: equalProjects(10), defaultRate: 45 });
  assert.equal(result.chosen.keys.length, 5);
  assert.equal(result.chosen.shareHigh, 0.5);
  assert.match(result.rule.text, /With 10 qualifying projects \(4 to 10\)/);
});

test('11 qualifying projects: still the fewest that reach half, when that is 10 or fewer', () => {
  const result = calculateCosts({ projects: equalProjects(11), defaultRate: 45 });
  assert.equal(result.chosen.keys.length, 6);
  assert.equal(result.rule.id, 'half');
  assert.match(result.rule.text, /With 11 qualifying projects \(more than 10\)/);
});

test('more than 10 needed to reach half: the 10 with the highest cost', () => {
  const projects = equalProjects(25, 10);
  projects[24] = project(2500, 12); // the largest, last in the input
  const result = calculateCosts({ projects, defaultRate: 45 });
  assert.equal(result.rule.id, 'top-10');
  assert.equal(result.chosen.keys.length, 10);
  assert.equal(result.chosen.keys[0], 'P-2500');
  // Ties between the equal projects go to the lower key: P-100 to P-900.
  assert.deepEqual(result.chosen.keys.slice(1), ['P-100', 'P-200', 'P-300', 'P-400', 'P-500', 'P-600', 'P-700', 'P-800', 'P-900']);
  assert.match(result.rule.text, /the 10 with the highest qualifying expenditure/);
});

test('a tie on the high figure goes to the higher low figure, then the lower key', () => {
  const sure = project(30, 10);
  const lessSure = project(10, 10, { confidence: 'medium' });
  const sameAsSure = project(20, 10);
  const ranked = rankProjects(
    [lessSure, sameAsSure, sure].map((p) => ({
      key: p.key,
      high: { pence: 45000 },
      low: { pence: p.labels[0].confidence === 'high' ? 45000 : 0 },
    }))
  );
  assert.deepEqual(ranked.map((p) => p.key), ['P-20', 'P-30', 'P-10']);
  // And the order is the same whatever order the projects come in.
  const again = calculateCosts({ projects: [sure, lessSure, sameAsSure, project(40, 1)], defaultRate: 45 });
  assert.deepEqual(again.projects.map((p) => p.key), ['P-20', 'P-30', 'P-10', 'P-40']);
});

test('every reason a project does not count', () => {
  assert.equal(reasonNotCounted({ assessment: null }), 'not assessed');
  assert.equal(reasonNotCounted({ assessment: 'matches', decision: null }), 'waiting for approval');
  assert.equal(reasonNotCounted({ assessment: 'matches', decision: 'rejected' }), 'rejected');
  assert.equal(reasonNotCounted({ assessment: 'does not match', decision: 'approved' }), 'does not match');
  assert.equal(reasonNotCounted({ assessment: 'does not match', decision: 'rejected' }), 'rejected');
  assert.equal(reasonNotCounted({ assessment: 'unclear', decision: null }), 'unclear');
  assert.equal(reasonNotCounted({ assessment: 'matches', decision: 'approved' }), null);

  const result = calculateCosts({
    projects: [
      project(1, 10, { assessment: null, decision: null }),
      project(10, 10, { decision: null }), // unapproved
      project(20, 10, { decision: 'rejected' }),
      project(30, 10, { assessment: 'unclear', decision: null }),
      project(40, 10, { label: 'none' }), // approved, but nothing labelled direct or indirect
      project(50, 0), // approved, but no hours in the period
      project(60, 10),
    ],
    defaultRate: 45,
  });
  assert.deepEqual(result.projects.map((p) => p.key), ['P-60']);
  assert.deepEqual(
    result.notCounted.map((p) => [p.key, p.reason]),
    [
      ['P-1', 'not assessed'],
      ['P-10', 'waiting for approval'],
      ['P-20', 'rejected'],
      ['P-30', 'unclear'],
      ['P-40', 'no counting hours'],
      ['P-50', 'no counting hours'],
    ]
  );
  assert.match(result.notCounted[1].text, /not approved it yet/);
  assert.equal(result.rule.id, 'all');
});

test('no counting project: nothing to describe', () => {
  const result = calculateCosts({ projects: [project(1, 10, { decision: null })], defaultRate: 45 });
  assert.deepEqual(result.projects, []);
  assert.equal(result.rule.id, 'none');
  assert.equal(result.totals.costHighPence, 0);
  assert.equal(result.chosen.shareHigh, 0);
  assert.deepEqual(result.warnings, []);
});

test('rates per person replace the default for the hours that person logged', () => {
  const shared = {
    key: 'P-1',
    summary: 'Shared work',
    assessment: 'matches',
    decision: 'approved',
    labels: [{ key: 'P-2', label: 'direct', confidence: 'high' }],
    hours: [
      { key: 'P-2', accountId: 'acc-a', hours: 10 },
      { key: 'P-2', accountId: 'acc-b', hours: 10 },
      { key: 'P-2', accountId: 'acc-c', hours: 0.5 },
    ],
  };
  const result = calculateCosts({ projects: [shared], defaultRate: 45, rates: { 'acc-b': 60, 'acc-c': 70.5 } });
  // 10 h x £45 + 10 h x £60 + 0.5 h x £70.50 = £450 + £600 + £35.25
  assert.equal(result.projects[0].costHighPence, 108525);
  assert.equal(result.projects[0].hoursHigh, 20.5);
  assert.equal(formatPounds(108525), '£1,085');
});

test('the low figure counts only high-confidence labels, and warns when the choice is thin on it', () => {
  const unsure = (number, hours) => project(number, hours, { confidence: 'medium' });
  const result = calculateCosts({
    projects: [unsure(1, 100), unsure(10, 90), unsure(20, 80), project(30, 70), project(40, 60)],
    defaultRate: 10,
  });
  assert.deepEqual(result.chosen.keys, ['P-1', 'P-10', 'P-20']);
  assert.equal(result.projects[0].hoursLow, 0);
  assert.equal(result.totals.hoursLow, 130);
  assert.equal(result.chosen.costLowPence, 0);
  assert.equal(result.chosen.shareLow, 0);
  assert.match(result.warnings.join(' '), /the chosen projects cover 0% of the cost, less than half/);

  const allUnsure = calculateCosts({ projects: [unsure(1, 10)], defaultRate: 10 });
  assert.equal(allUnsure.chosen.shareLow, null);
  assert.match(allUnsure.warnings.join(' '), /No counting work item has a high-confidence label/);
});

test('indirect activities are counted and reported separately', () => {
  const mixed = {
    key: 'P-1',
    summary: 'Mixed',
    assessment: 'matches',
    decision: 'approved',
    labels: [
      { key: 'P-2', label: 'direct', confidence: 'high' },
      { key: 'P-3', label: 'indirect', confidence: 'medium' },
      { key: 'P-4', label: 'none', confidence: 'high' },
    ],
    hours: [
      { key: 'P-2', accountId: 'a', hours: 10 },
      { key: 'P-3', accountId: 'a', hours: 4 },
      { key: 'P-4', accountId: 'a', hours: 50 },
    ],
  };
  const [row] = calculateCosts({ projects: [mixed], defaultRate: 50 }).projects;
  assert.equal(row.hoursHigh, 14);
  assert.equal(row.hoursLow, 10);
  assert.deepEqual(row.indirect, { hoursLow: 0, hoursHigh: 4, costLowPence: 0, costHighPence: 20000 });
});

test('hours on unlabelled work items and on the epic itself are left out, with a warning', () => {
  const late = project(1, 10);
  late.hours.push({ key: 'P-7', accountId: 'acc-a', hours: 6 });
  late.epicHours = 2;
  const result = calculateCosts({ projects: [late], defaultRate: 45 });
  assert.equal(result.projects[0].hoursHigh, 10);
  assert.match(result.warnings[0], /P-1: P-7 logged 6 h in the claim period but has no label/);
  assert.match(result.warnings[1], /P-1: 2 h logged on the epic itself don't count/);
});

test('costInputsFromJira takes in-period hours per person and only current decisions', () => {
  const worklog = (day, hours, accountId = 'acc-a') => ({ started: `${day}T09:00:00.000+0000`, timeSpentSeconds: hours * 3600, author: { accountId } });
  const epics = [
    { key: 'FL-1', fields: { summary: 'Categorisation', worklog: { worklogs: [worklog('2025-03-01', 1)] } } },
    { key: 'FL-10', fields: { summary: 'Forecasting', worklog: { worklogs: [] } } },
  ];
  const children = [
    { key: 'FL-2', fields: { parent: { key: 'FL-1' }, worklog: { worklogs: [worklog('2025-01-01', 3), worklog('2025-12-31', 2, 'acc-b'), worklog('2026-01-01', 7)] } } },
    { key: 'FL-11', fields: { parent: { key: 'FL-10' }, worklog: { worklogs: [worklog('2024-11-04', 8), worklog('2025-06-01', 5)] } } },
  ];
  const records = {
    'FL-1': { epicKey: 'FL-1', assessment: 'matches', savedAt: 't2', issueLabels: [{ key: 'FL-2', label: 'direct', confidence: 'high' }] },
    'FL-10': { epicKey: 'FL-10', assessment: 'matches', savedAt: 't3', issueLabels: [] },
  };
  const decisions = {
    'FL-1': { epicKey: 'FL-1', decision: 'approved', assessmentSavedAt: 't2' },
    'FL-10': { epicKey: 'FL-10', decision: 'approved', assessmentSavedAt: 't1' }, // made on an older assessment
  };
  const inputs = costInputsFromJira({ epics, children, records, decisions, period: { start: '2025-01-01', end: '2025-12-31' } });
  assert.deepEqual(inputs[0].hours, [
    { key: 'FL-2', accountId: 'acc-a', hours: 3 },
    { key: 'FL-2', accountId: 'acc-b', hours: 2 },
  ]);
  assert.equal(inputs[0].epicHours, 1);
  assert.equal(inputs[0].decision, 'approved');
  assert.equal(inputs[1].decision, null);
  assert.deepEqual(inputs[1].hours, [{ key: 'FL-11', accountId: 'acc-a', hours: 5 }]);

  const byPerson = hoursByPerson({ fields: { worklog: { worklogs: [worklog('2025-05-05', 1.5), { started: '2025-05-05T09:00:00.000+0000', timeSpentSeconds: 1800 }] } } }, { start: '2025-01-01', end: '2025-12-31' });
  assert.deepEqual([...byPerson], [['acc-a', 1.5], ['unknown', 0.5]]);
});

test('costsForAgent formats every figure', () => {
  const result = calculateCosts({ projects: [project(1, 170), project(10, 140), project(30, 80, { confidence: 'low' }), project(40, 84)], defaultRate: 45 });
  const answer = costsForAgent({
    result,
    projectKey: 'P',
    period: { start: '2025-01-01', end: '2025-12-31', source: 'saved' },
    defaultRate: 45,
    ownRates: 1,
  });
  assert.equal(answer.rates, '£45 an hour by default; 1 person has their own rate');
  assert.deepEqual(answer.countingProjects[0], { epicKey: 'P-1', summary: 'Project 1', hours: '170 h', staffCost: '£7,650', shareOfTotal: '36%', onTheForm: true });
  assert.equal(answer.countingProjects[3].hours, '0 h to 80 h');
  assert.equal(answer.total.staffCost, '£17,730 to £21,330');
  assert.deepEqual(answer.projectsTheFormMustDescribe, ['P-1', 'P-10', 'P-40']);
  assert.equal(answer.shareTheyCover, '83% of the high figure and 100% of the low figure');
  assert.match(answer.note, /^Staff costs only/);
});

test('formatting', () => {
  assert.equal(formatPounds(2133000), '£21,330');
  assert.equal(formatPounds(1234567890), '£12,345,679');
  assert.equal(formatPounds(49), '£0');
  assert.equal(formatPercent(0.831), '83%');
  assert.equal(formatHours(474), '474 h');
  assert.equal(formatHours(1234.5), '1,234.5 h');
  assert.equal(formatHours(1 / 3), '0.33 h');
  assert.deepEqual(chooseProjects([]).chosen, []);
});
