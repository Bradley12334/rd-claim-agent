// Unit tests for src/lib/build.js. Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  EVIDENCE_LIMITS,
  MAX_EVIDENCE_BYTES,
  buildEvidence,
  buildEvidenceThatFits,
  buildProjectList,
  isPartial,
  jsonBytes,
  mapWithLimit,
} from '../src/lib/build.js';

const PERIOD = { start: '2025-01-01', end: '2025-12-31' };
const adf = (t) => ({ type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: t }] }] });
const worklog = (day, hours) => ({ started: `${day}T09:00:00.000+0000`, timeSpentSeconds: hours * 3600 });
const worklogField = (...logs) => ({ worklogs: logs, total: logs.length, maxResults: 20, startAt: 0 });
const comment = (t, day = '2026-12-09') => ({ author: { displayName: 'Bradley' }, created: `${day}T18:00:00.000+0000`, body: adf(t) });

const epic = (key, summary, logs = []) => ({
  key,
  fields: { summary, status: { name: 'Done' }, issuetype: { name: 'Epic' }, labels: [], description: adf(`About ${summary}`), worklog: worklogField(...logs), comment: { comments: [], total: 0 } },
});
const child = (key, parentKey, logs, extra = {}) => ({
  key,
  fields: {
    parent: { key: parentKey },
    summary: `Work item ${key}`,
    issuetype: { name: 'Task' },
    status: { name: 'Done' },
    labels: [],
    description: adf(`Description of ${key}`),
    comment: { comments: [], total: 0 },
    worklog: worklogField(...logs),
    ...extra,
  },
});

test('buildProjectList adds up hours per epic inside the period only', () => {
  const epics = [epic('FL-1', 'Real-time transaction categorisation'), epic('FL-10', 'Forecasts for short histories', [worklog('2025-02-01', 1)])];
  const children = [
    child('FL-2', 'FL-1', [worklog('2025-02-03', 8), worklog('2025-02-05', 8)]),
    child('FL-3', 'FL-1', [worklog('2025-03-01', 4)]),
    child('FL-11', 'FL-10', [worklog('2024-11-18', 8), worklog('2025-01-08', 12)]),
    child('XY-1', 'XY-9', [worklog('2025-01-08', 99)]), // another epic's child: ignored
  ];
  const remoteLinksByEpic = {
    'FL-1': [{ object: { url: 'https://x.atlassian.net/wiki/spaces/FL/pages/111/Design', title: 'Design: categorisation' } }],
  };
  assert.deepEqual(buildProjectList({ epics, children, remoteLinksByEpic, period: PERIOD }), [
    {
      key: 'FL-1',
      summary: 'Real-time transaction categorisation',
      status: 'Done',
      childWorkItems: 2,
      hoursInPeriod: 20,
      confluencePages: [{ title: 'Design: categorisation', url: 'https://x.atlassian.net/wiki/spaces/FL/pages/111/Design' }],
    },
    { key: 'FL-10', summary: 'Forecasts for short histories', status: 'Done', childWorkItems: 1, hoursInPeriod: 13, confluencePages: [] },
  ]);
});

test('buildProjectList copes with an epic that has no children or links', () => {
  const [only] = buildProjectList({ epics: [epic('FL-46', 'Fewer failed bank connections')], period: PERIOD });
  assert.equal(only.childWorkItems, 0);
  assert.equal(only.hoursInPeriod, 0);
  assert.deepEqual(only.confluencePages, []);
});

test('buildEvidence returns the epic, work items, comments, hours and page text', () => {
  const evidence = buildEvidence({
    epic: epic('FL-1', 'Real-time transaction categorisation'),
    children: [
      child('FL-5', 'FL-1', [worklog('2025-04-01', 16), worklog('2026-01-05', 3)], {
        comment: { comments: [comment('96.3% but 85 ms at p95. Too slow for our CPU budget.')], total: 1 },
      }),
    ],
    pages: [{ title: 'Design: categorisation', url: 'https://x.atlassian.net/wiki/spaces/FL/pages/111', storage: '<h2>Result</h2><p>Both targets met.</p>' }],
    period: PERIOD,
  });
  assert.equal(evidence.epic.key, 'FL-1');
  assert.equal(evidence.epic.description, 'About Real-time transaction categorisation');
  assert.equal(evidence.totalHours, 16);
  assert.equal(evidence.hoursCover, 'worklogs starting from 2025-01-01 to 2025-12-31, both days included');
  assert.deepEqual(evidence.workItems[0], {
    key: 'FL-5',
    type: 'Task',
    summary: 'Work item FL-5',
    status: 'Done',
    labels: [],
    description: 'Description of FL-5',
    comments: [{ author: 'Bradley', date: '2026-12-09', text: '96.3% but 85 ms at p95. Too slow for our CPU budget.' }],
    hours: 16,
  });
  assert.deepEqual(evidence.confluencePages, [
    { title: 'Design: categorisation', url: 'https://x.atlassian.net/wiki/spaces/FL/pages/111', text: '## Result\n\nBoth targets met.' },
  ]);
  assert.deepEqual(evidence.notes, []);
});

test('buildEvidence says when no Confluence page is linked, and counts all dates without a period', () => {
  const evidence = buildEvidence({
    epic: epic('FL-30', 'Scam payment warnings', [worklog('2024-06-01', 2)]),
    children: [child('FL-31', 'FL-30', [worklog('2025-05-01', 6)])],
    pages: [],
    period: { start: null, end: null },
  });
  assert.equal(evidence.totalHours, 8);
  assert.equal(evidence.epic.hoursOnEpicItself, 2);
  assert.match(evidence.hoursCover, /all worklogs/);
  assert.deepEqual(evidence.notes, ['No Confluence page is linked to FL-30.']);
});

test('buildEvidence reports a page it could not read', () => {
  const evidence = buildEvidence({
    epic: epic('FL-1', 'Categorisation'),
    children: [],
    pages: [{ title: 'Private page', url: 'https://x/wiki/spaces/FL/pages/9', error: 'Confluence page 9 failed with status 403' }],
    period: PERIOD,
  });
  assert.deepEqual(evidence.confluencePages, [{ title: 'Private page', url: 'https://x/wiki/spaces/FL/pages/9', error: 'Confluence page 9 failed with status 403' }]);
  assert.ok(evidence.notes.includes('FL-1 has no child work items.'));
});

test('buildEvidence trims comments to 1,000 and pages to 6,000 characters by default', () => {
  const longComment = 'evidence '.repeat(200); // 1,800 characters
  const longPage = `<p>${'design notes '.repeat(1000)}</p>`; // 13,000 characters of text
  const evidence = buildEvidence({
    epic: epic('FL-1', 'Categorisation'),
    children: [child('FL-2', 'FL-1', [], { comment: { comments: [comment(longComment)], total: 1 } })],
    pages: [{ title: 'Design', url: 'https://x/wiki/spaces/FL/pages/1', storage: longPage }],
    period: PERIOD,
  });
  assert.ok(evidence.workItems[0].comments[0].text.length <= 1000);
  assert.ok(evidence.workItems[0].comments[0].text.endsWith('…'));
  assert.ok(evidence.confluencePages[0].text.length <= 6000);
  assert.deepEqual(evidence.notes, ['2 long texts were shortened; each ends with "…".']);
  assert.deepEqual(EVIDENCE_LIMITS[0], { description: 4000, comment: 1000, page: 6000 });
});

test('buildEvidenceThatFits keeps a large epic under 100 KB', () => {
  const children = Array.from({ length: 60 }, (_, i) =>
    child(`FL-${i + 2}`, 'FL-1', [worklog('2025-03-03', 1)], {
      description: adf('detail '.repeat(800)),
      comment: { comments: Array.from({ length: 8 }, () => comment('finding '.repeat(150))), total: 8 },
    })
  );
  const input = {
    epic: epic('FL-1', 'Huge project'),
    children,
    pages: [{ title: 'Design', url: 'https://x/wiki/spaces/FL/pages/1', storage: `<p>${'page '.repeat(3000)}</p>` }],
    period: PERIOD,
  };
  assert.ok(jsonBytes(buildEvidence(input)) > MAX_EVIDENCE_BYTES, 'the test input should start too big');
  const evidence = buildEvidenceThatFits(input);
  assert.ok(jsonBytes(evidence) <= MAX_EVIDENCE_BYTES, `size ${jsonBytes(evidence)}`);
  assert.equal(evidence.totalHours, 60, 'hours still count every work item');
});

test('buildEvidenceThatFits drops comments, then work items, when it must, and says so', () => {
  const children = Array.from({ length: 10 }, (_, i) =>
    child(`FL-${i + 2}`, 'FL-1', [worklog('2025-03-03', 2)], { comment: { comments: [comment('x'.repeat(150))], total: 1 } })
  );
  const evidence = buildEvidenceThatFits({ epic: epic('FL-1', 'Small'), children, pages: [], period: PERIOD }, 1500);
  assert.ok(jsonBytes(evidence) <= 1500, `size ${jsonBytes(evidence)}`);
  assert.ok(evidence.workItems.length < 10);
  assert.equal(evidence.totalHours, 20);
  assert.ok(evidence.notes.some((note) => /comments were left out/.test(note)));
  assert.ok(evidence.notes.some((note) => /Only the first \d+ of 10 work items/.test(note)));
});

test('isPartial spots worklog and comment lists that Jira cut short', () => {
  assert.equal(isPartial({ worklogs: new Array(20).fill({}), total: 25 }), true);
  assert.equal(isPartial({ worklogs: [{}, {}], total: 2 }), false);
  assert.equal(isPartial({ comments: [], total: 3 }), true);
  assert.equal(isPartial(undefined), false);
});

test('mapWithLimit keeps the order and never runs more than the limit at once', async () => {
  let running = 0;
  let most = 0;
  const results = await mapWithLimit([5, 1, 4, 2, 3, 6, 7], 3, async (n, i) => {
    running += 1;
    most = Math.max(most, running);
    await new Promise((resolve) => setTimeout(resolve, n * 2));
    running -= 1;
    return `${i}:${n * 10}`;
  });
  assert.deepEqual(results, ['0:50', '1:10', '2:40', '3:20', '4:30', '5:60', '6:70']);
  assert.ok(most <= 3);
  assert.deepEqual(await mapWithLimit([], 3, async () => 1), []);
});
