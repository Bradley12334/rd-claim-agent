// Unit tests for src/form.js, the Additional Information Form draft. Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ANSWER_HEADINGS,
  DRAFT_WARNING,
  buildDraft,
  buildSources,
  draftForAgent,
  draftTitle,
  escapeXml,
  indirectLine,
  parseAnswers,
  readCitation,
  reliefLines,
  renderDraft,
  sentenceText,
  splitSentences,
} from '../src/form.js';

const SITE = 'https://example.atlassian.net';

/** Answers for one project, every heading with one cited sentence unless given. */
function answers(epicKey, overrides = {}) {
  return {
    epicKey,
    field: 'Machine learning for text classification [P-2].',
    baseline: 'Rules matched 80% of items [P-2].',
    advance: 'A model that is right 95% of the time within 50 ms [Design: new parser].',
    uncertainties: 'It was unknown whether a small model could reach 95% within 50 ms [P-3, P-4].',
    how: 'The team tested two models; the first was too slow [P-3]. The second met the target [P-4].',
    ...overrides,
  };
}

/** Two epics, P-1 and P-10, with work items and one linked page each. */
function sources() {
  const epics = [
    { key: 'P-1', fields: { summary: 'Smart parser' } },
    { key: 'P-10', fields: { summary: 'Forecasts, short histories & more' } },
  ];
  const children = [
    { key: 'P-2', fields: { summary: 'Baseline', parent: { key: 'P-1' } } },
    { key: 'P-3', fields: { summary: 'First model', parent: { key: 'P-1' } } },
    { key: 'P-4', fields: { summary: 'Second model', parent: { key: 'P-1' } } },
    { key: 'P-11', fields: { summary: 'Data set', parent: { key: 'P-10' } } },
  ];
  const pagesByEpic = {
    'P-1': [{ title: 'Design: new parser', url: `${SITE}/wiki/spaces/P/pages/1/Design`, otherTitles: ['Design: the new parser'] }],
    'P-10': [{ title: 'Approach: forecasting, short histories', url: `${SITE}/wiki/spaces/P/pages/2/Approach` }],
  };
  return buildSources({ epics, children, pagesByEpic, siteBase: SITE });
}

/** A calculateCosts result where P-1 and P-10 are chosen. */
function costs() {
  const figures = (key, summary, low, high, indirect = 0) => ({
    key,
    summary,
    hoursLow: low,
    hoursHigh: high,
    costLowPence: low * 4500,
    costHighPence: high * 4500,
    indirect: { hoursLow: indirect, hoursHigh: indirect, costLowPence: indirect * 4500, costHighPence: indirect * 4500 },
    share: 0.5,
    chosen: true,
  });
  return {
    projects: [figures('P-1', 'Smart parser', 100, 120, 10), figures('P-10', 'Forecasts, short histories & more', 90, 90)],
    chosen: { keys: ['P-1', 'P-10'], shareHigh: 1, shareLow: 1 },
    rule: { id: 'all', text: "With 2 qualifying projects, HMRC's guidance says to describe each one on the Additional Information Form." },
  };
}

const PERIOD = { start: '2025-01-01', end: '2025-12-31' };

test('parseAnswers takes a JSON array, in a code fence too, and orders it like the chosen projects', () => {
  const text = '```json\n' + JSON.stringify([answers('p-10'), answers('P-1')]) + '\n```';
  const result = parseAnswers(text, { chosenKeys: ['P-1', 'P-10'] });
  assert.equal(result.ok, true, result.error);
  assert.deepEqual(result.projects.map((project) => project.epicKey), ['P-1', 'P-10']);
  assert.deepEqual(Object.keys(result.projects[0].answers), ANSWER_HEADINGS.map((heading) => heading.id));

  const wrapped = parseAnswers({ projects: [{ ...answers('P-1'), field: undefined, mainField: ['Line one.', 'Line two.'], uncertainty: 'U [P-3].', uncertainties: undefined }] }, { chosenKeys: ['P-1'] });
  assert.equal(wrapped.ok, true, wrapped.error);
  assert.equal(wrapped.projects[0].answers.field, 'Line one.\nLine two.');
  assert.equal(wrapped.projects[0].answers.uncertainties, 'U [P-3].');
});

test('parseAnswers refuses what draft-form cannot write, and says what to fix', () => {
  const chosen = { chosenKeys: ['P-1', 'P-10'] };
  const fails = (input, pattern, options = chosen) => {
    const result = parseAnswers(input, options);
    assert.equal(result.ok, false);
    assert.match(result.error, /^Nothing was written: /);
    assert.match(result.error, pattern);
  };
  fails('', /answersJson is empty/);
  fails('{not json', /not valid JSON/);
  fails('[]', /one entry per project/);
  fails('[1]', /entry 1 of answersJson is not an object/);
  fails(JSON.stringify([{ field: 'x' }]), /entry 1 of answersJson has no epicKey/);
  fails(JSON.stringify([answers('P-1'), answers('P-1')]), /two entries for P-1/);
  fails(JSON.stringify([answers('P-1', { baseline: ' ', how: '' })]), /P-1 has no baseline and how answer.*Not enough evidence/);
  fails(JSON.stringify([answers('P-1'), answers('P-10'), answers('P-30')]), /calculate-costs did not choose P-30 for the form\. The form must describe P-1 and P-10/);
  fails(JSON.stringify([answers('P-1')]), /there are no answers for P-10\. The form must describe P-1 and P-10/);
  fails(JSON.stringify([answers('P-1', { how: 'x'.repeat(6001) })]), /how answer for P-1 is 6001 characters/, { chosenKeys: ['P-1'] });
});

test('splitSentences gives each citation to the sentence it follows', () => {
  const sentences = splitSentences(
    'First claim [P-2]. Second claim. [P-3] Third, e.g. with an abbreviation, has none. Fourth ends here [P-4, P-2]'
  );
  assert.deepEqual(sentences.map(sentenceText), ['First claim.', 'Second claim.', 'Third, e.g. with an abbreviation, has none.', 'Fourth ends here']);
  assert.deepEqual(
    sentences.map((sentence) => sentence.parts.filter((part) => part.cite).map((part) => part.cite)),
    [['P-2'], ['P-3'], [], ['P-4, P-2']]
  );
  const leading = splitSentences('[P-2] The rest follows.');
  assert.equal(leading.length, 1);
  assert.equal(sentenceText(leading[0]), 'The rest follows.');
});

test('readCitation finds keys and page titles, even titles with commas, and reports what it cannot find', () => {
  const known = sources();
  const ids = (content) => readCitation(content, known).refs.map((ref) => ref.id);
  assert.deepEqual(ids('P-3, p-4'), ['P-3', 'P-4']);
  assert.deepEqual(ids('P-11; Approach: forecasting, short histories'), ['P-11', `page:${SITE}/wiki/spaces/P/pages/2/Approach`]);
  assert.deepEqual(ids('“Design: the new parser”, comment on P-2'), [`page:${SITE}/wiki/spaces/P/pages/1/Design`, 'P-2']);
  assert.deepEqual(ids('new parser design page, P-3'), ['P-3'], 'a qualifier next to a source is ignored');
  assert.deepEqual(ids('forecasting, short histories'), [`page:${SITE}/wiki/spaces/P/pages/2/Approach`], 'a shortened title still matches');
  assert.deepEqual(readCitation('P-3, P-99', known).unknown, ['P-99']);
  assert.deepEqual(readCitation('the team meeting notes', known).unknown, ['the team meeting notes']);
  assert.deepEqual(readCitation('P-2 comments', known).unknown, []);
});

test('buildDraft numbers sources per project, reuses numbers and lists what a person must check', () => {
  const parsed = parseAnswers(
    [
      answers('P-1', { baseline: 'Not enough evidence. No record says what was known before [P-99].', field: 'Machine learning. It is a field [P-11].' }),
      answers('P-10', { field: 'Forecasting [Approach: forecasting, short histories].', how: 'They tried things.' }),
    ],
    { chosenKeys: ['P-1', 'P-10'] }
  );
  const draft = buildDraft({ projects: parsed.projects, costs: costs(), period: PERIOD, sources: sources() });
  const [first, second] = draft.projects;
  assert.deepEqual(first.footnotes.map((source) => source.id), ['P-11', `page:${SITE}/wiki/spaces/P/pages/1/Design`, 'P-3', 'P-4']);
  assert.deepEqual(second.footnotes.map((source) => source.id), [`page:${SITE}/wiki/spaces/P/pages/2/Approach`, 'P-2', `page:${SITE}/wiki/spaces/P/pages/1/Design`, 'P-3', 'P-4']);
  assert.deepEqual(draft.review.uncited, ['P-1, heading 1 (main field): "Machine learning."', 'P-10, heading 5 (how): "They tried things."']);
  assert.deepEqual(draft.review.gaps, ['P-1, heading 2 (baseline): Not enough evidence. No record says what was known before.']);
  assert.deepEqual(draft.review.notFound, ['P-1, heading 2 (baseline): "P-99" is not a work item or linked Confluence page in this space.']);
  assert.equal(draft.review.otherProjects.length, 5);
  assert.match(draft.review.otherProjects[0], /^P-1, heading 1 \(main field\): P-11 belongs to P-10, not P-1\.$/);
  assert.equal(draft.title, 'R&D claim draft: 1 January 2025 to 31 December 2025');
  assert.deepEqual(draft.counts, { sentences: 13, cited: 9, footnotes: 9 });
});

test('renderDraft writes the warning panel, six headings per project and linked footnotes, all escaped', () => {
  const parsed = parseAnswers([answers('P-1', { field: 'Text & data <mining> "classification".' }), answers('P-10')], { chosenKeys: ['P-1', 'P-10'] });
  const draft = buildDraft({ projects: parsed.projects, costs: costs(), period: PERIOD, sources: sources() });
  const html = renderDraft(draft, { today: new Date('2026-12-13T20:00:00Z') });

  assert.ok(html.startsWith('<ac:structured-macro ac:name="warning"'));
  assert.ok(html.includes(`<p><strong>${escapeXml(DRAFT_WARNING)}</strong></p>`));
  assert.match(html, /Sentences without a source \(1\)<\/strong><\/p><ul><li>P-1, heading 1 \(main field\): &quot;Text &amp; data &lt;mining&gt; &quot;classification&quot;\.&quot;<\/li><\/ul>/);
  assert.equal((html.match(/<h2>/g) ?? []).length, 2);
  assert.equal((html.match(/<h3>/g) ?? []).length, 12);
  assert.ok(html.includes("<h3>6. The tax relief you're claiming and the amount</h3>"));
  assert.ok(html.includes('<h3>4. The scientific or technological uncertainties that the company faced</h3>'));
  assert.ok(html.includes(`<h2><a href="${SITE}/browse/P-1">P-1: Smart parser</a></h2>`));
  assert.ok(html.includes(`<h2><a href="${SITE}/browse/P-10">P-10: Forecasts, short histories &amp; more</a></h2>`));
  assert.ok(html.includes(`Rules matched 80% of items<sup><a href="${SITE}/browse/P-2">[1]</a></sup>.`));
  assert.ok(html.includes(`<sup><a href="${SITE}/browse/P-3">[3]</a></sup><sup><a href="${SITE}/browse/P-4">[4]</a></sup>`));
  assert.ok(html.includes(`<li><a href="${SITE}/wiki/spaces/P/pages/1/Design">Design: new parser (Confluence page)</a></li>`));
  assert.ok(html.includes('<p><em>Qualifying indirect activities: 10 h on work items labelled indirect, £450 of staff costs, included in the figures under heading 6.</em></p>'));
  assert.ok(html.includes('Qualifying indirect activities: no work item in this project is labelled indirect'));
  assert.ok(html.includes('Staff costs in the claim period: £4,500 to £5,400, from 100 h to 120 h logged'));
  assert.ok(html.includes('Made by R&amp;D Claim Agent on 13 December 2026'));
  assert.ok(html.includes('https://www.gov.uk/guidance/submit-detailed-information-before-you-claim-research-and-development-rd-tax-relief'));
  assert.doesNotMatch(html, /&(?!amp;|lt;|gt;|quot;)/, 'every & is escaped');
  for (const tag of ['p', 'h2', 'h3', 'h4', 'ul', 'ol', 'li', 'sup', 'a', 'em', 'strong']) {
    const opened = (html.match(new RegExp(`<${tag}[ >]`, 'g')) ?? []).length;
    const closed = (html.match(new RegExp(`</${tag}>`, 'g')) ?? []).length;
    assert.equal(opened, closed, `<${tag}> opened ${opened} times, closed ${closed}`);
  }
});

test('a draft where every sentence has a source says so in the panel', () => {
  const parsed = parseAnswers([answers('P-1'), answers('P-10')], { chosenKeys: ['P-1', 'P-10'] });
  const draft = buildDraft({ projects: parsed.projects, costs: costs(), period: PERIOD, sources: sources() });
  assert.deepEqual(draft.review.uncited, []);
  assert.match(renderDraft(draft), /All 12 sentences cite their sources\./);
  const answer = draftForAgent({ draft, spaceKey: 'P', page: { title: draft.title, url: `${SITE}/wiki/x`, action: 'created', version: 1 } });
  assert.deepEqual(answer.projects[0], { epicKey: 'P-1', summary: 'Smart parser', sentences: 6, sentencesWithSources: 6, footnotes: 4 });
  assert.equal(answer.page.action, 'created');
  assert.match(answer.tellTheUser, /qualified person must review it before anything is filed/);
});

test('the headings, title and cost lines read as HMRC and the Costs tab write them', () => {
  assert.deepEqual(
    ANSWER_HEADINGS.map((heading) => heading.title),
    [
      'The main field of science or technology',
      'The baseline level of science or technology that the company planned to advance',
      'The advance in scientific or technological knowledge that the company aims to achieve',
      'The scientific or technological uncertainties that the company faced',
      'How your project seeks to overcome these uncertainties',
    ]
  );
  assert.equal(draftTitle({ start: '2024-04-01', end: '2025-03-31' }), 'R&D claim draft: 1 April 2024 to 31 March 2025');
  assert.match(indirectLine({ indirect: { hoursLow: 4, hoursHigh: 6.5, costLowPence: 18000, costHighPence: 29250 } }), /4 h to 6\.5 h on work items labelled indirect, £180 to £293 of staff costs/);
  const [costLine, otherCosts] = reliefLines({ hoursLow: 170, hoursHigh: 170, costLowPence: 765000, costHighPence: 765000 });
  assert.match(costLine, /^Staff costs in the claim period: £7,650, from 170 h logged/);
  assert.equal(otherCosts, 'Staff costs only. Add subcontractor, software, cloud and other qualifying costs with your adviser. The type of relief and the amount to claim are for the company and its adviser to decide.');
});
