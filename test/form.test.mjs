// Unit tests for src/form.js, the form draft the Create form draft button makes. Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DRAFT_LIMITS,
  DRAFT_WARNING,
  FORM_HEADINGS,
  buildDraft,
  draftSummary,
  draftTitle,
  escapeXml,
  headingForSection,
  headingForSentence,
  indirectLine,
  listWords,
  pageSections,
  pickEvidence,
  reliefLines,
  renderDraft,
  sentencesOf,
} from '../src/form.js';

const SITE = 'https://example.atlassian.net';
const PERIOD = { start: '2025-01-01', end: '2025-12-31' };

/** Jira's rich text (ADF) with one paragraph per blank-line-separated block. */
const adf = (text) => ({
  type: 'doc',
  version: 1,
  content: text.split(/\n\s*\n/).map((part) => ({ type: 'paragraph', content: [{ type: 'text', text: part }] })),
});

const issue = (key, summary, description, comments = [], parent = null) => ({
  key,
  fields: {
    summary,
    description: adf(description),
    comment: { comments: comments.map((body) => ({ body: adf(body) })) },
    ...(parent ? { parent: { key: parent } } : {}),
  },
});

const DESIGN_PAGE = {
  title: 'Design: new parser',
  url: `${SITE}/wiki/spaces/P/pages/1/Design`,
  storage:
    '<h2>Context</h2><p>Rules matched 80% of items &amp; took 2 ms.</p>' +
    "<h2>What we did not know</h2><p>Whether a small model could reach 95% within 50 ms. Nobody had published one.</p>" +
    '<h2>Approaches tried</h2><ul><li><p>Rules: 80%.</p></li><li><p>Small transformer: 96% but 90 ms. Too slow.</p></li></ul>' +
    '<h2>Team</h2><p>Priya and Tom.</p>',
};

/** P-1 with three work items and the design page, and P-10 with one work item and no page. */
function project1() {
  const epic = issue('P-1', 'Smart parser', 'Parse every bank line as it arrives. Target: 95% accuracy within 50 ms.\n\nOwner: Priya');
  const children = [
    issue('P-2', 'Rules baseline', 'Score rules on the sample.', ['Baseline is 80%.', "Rules alone won't reach 95%."], 'P-1'),
    issue('P-3', 'Small transformer', 'Hypothesis: a small transformer keeps the accuracy. Unknown whether it fits in 50 ms.', ['Too slow at 90 ms.'], 'P-1'),
    issue('P-4', 'Ship it', 'Deploy with the standard template.', [], 'P-1'),
  ];
  const record = {
    issueLabels: [
      { key: 'P-2', label: 'direct', reason: 'SECRET REASON ONE', confidence: 'high' },
      { key: 'P-3', label: 'direct', reason: 'SECRET REASON TWO', confidence: 'high' },
      { key: 'P-4', label: 'none', reason: 'SECRET REASON THREE', confidence: 'high' },
    ],
    testsSummary: 'Advance: met. SECRET SUMMARY.',
  };
  const decision = { decision: 'approved', decidedBy: 'acc-dana', decidedAt: '2026-12-12T10:00:00.000Z' };
  return { epic, children, pages: [DESIGN_PAGE], record, decision };
}

function project10() {
  const epic = issue('P-10', 'Forecasts, short histories & more', 'Forecast cash for new customers.');
  const children = [issue('P-11', 'Literature review', 'Read published work on pooling.', [], 'P-10')];
  const record = { issueLabels: [{ key: 'P-11', label: 'indirect', reason: 'SECRET REASON FOUR', confidence: 'medium' }] };
  return {
    epic,
    children,
    pages: [{ title: 'Private notes', url: `${SITE}/wiki/spaces/P/pages/9/Private`, error: 'You do not have permission to see this page.' }],
    record,
    decision: { decision: 'approved', decidedBy: 'acc-gone', decidedAt: '2026-12-12T11:00:00.000Z' },
  };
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
    projects: [figures('P-1', 'Smart parser', 100, 120), figures('P-10', 'Forecasts, short histories & more', 90, 90, 10)],
    chosen: { keys: ['P-1', 'P-10'], shareHigh: 1, shareLow: 1 },
    rule: { id: 'all', text: "With 2 qualifying projects, HMRC's guidance says to describe each one on the Additional Information Form." },
  };
}

// Approvers are named from Jira when the draft is made; acc-gone has no name there.
const draftOf = () => buildDraft({ projects: [project1(), project10()], costs: costs(), period: PERIOD, siteBase: SITE, names: { 'acc-dana': 'Dana Lee' } });

test('the headings are HMRC’s, in order, with the sixth kept apart', () => {
  assert.deepEqual(
    FORM_HEADINGS.map((heading) => heading.id),
    ['field', 'baseline', 'advance', 'uncertainties', 'how']
  );
  assert.equal(FORM_HEADINGS[0].title, 'The main field of science or technology');
  assert.equal(FORM_HEADINGS[4].title, 'How your project seeks to overcome these uncertainties');
  assert.equal(draftTitle(PERIOD), 'R&D claim draft: 1 January 2025 to 31 December 2025');
  assert.equal(listWords(['A', 'B', 'C']), 'A, B and C');
  assert.equal(listWords(['A']), 'A');
});

test('page headings and Jira sentences go under the right form heading', () => {
  assert.equal(headingForSection('Context'), 'baseline');
  assert.equal(headingForSection('What we did not know'), 'uncertainties');
  assert.equal(headingForSection('What we don’t know'), 'uncertainties');
  assert.equal(headingForSection('Still open'), 'uncertainties');
  assert.equal(headingForSection('Approaches tried'), 'how');
  assert.equal(headingForSection('How we solved them'), 'how');
  assert.equal(headingForSection('Result'), 'how');
  assert.equal(headingForSection('Goals'), 'advance');
  assert.equal(headingForSection('Team'), null);
  assert.equal(headingForSection('Design principles'), null);

  assert.equal(headingForSentence('Unknown whether it fits in 50 ms.'), 'uncertainties');
  assert.equal(headingForSentence('Hypothesis: a small transformer keeps the accuracy.'), 'uncertainties');
  assert.equal(headingForSentence("Rules alone won't reach 95%."), 'how');
  assert.equal(headingForSentence('Too slow at 90 ms.'), 'how');
  assert.equal(headingForSentence('Baseline is 80%.'), 'baseline');
  assert.equal(headingForSentence('Target: 95% accuracy within 50 ms.'), 'advance');
  assert.equal(headingForSentence('Deploy with the standard template.'), null);
});

test('sentencesOf keeps whole sentences and drops list markers and headings', () => {
  assert.deepEqual(sentencesOf('Parse every line. Target: 95% within 50 ms.\n\n- First item here\n# Heading words here\nOk.'), [
    'Parse every line.',
    'Target: 95% within 50 ms.',
    'First item here',
  ]);
  assert.deepEqual(pageSections('## Context\nLine one.\n\n## Empty\n## Approaches tried\n- A\n- B').map((s) => s.heading), ['Context', 'Approaches tried']);
});

test('pickEvidence quotes page sections and sentences word for word, with their sources', () => {
  const { epic, children, pages } = project1();
  const picked = pickEvidence({ epic, children, pages, siteBase: SITE });
  assert.equal(picked.field.length, 0);
  assert.deepEqual(picked.baseline.map((quote) => quote.lines.join(' ')), ['Rules matched 80% of items & took 2 ms.', 'Baseline is 80%.']);
  assert.deepEqual(picked.advance.map((quote) => quote.lines.join(' ')), ['Target: 95% accuracy within 50 ms.']);
  assert.deepEqual(picked.uncertainties.map((quote) => quote.lines.join(' ')), [
    'Whether a small model could reach 95% within 50 ms. Nobody had published one.',
    'Hypothesis: a small transformer keeps the accuracy.',
    'Unknown whether it fits in 50 ms.',
  ]);
  assert.deepEqual(picked.how.map((quote) => quote.lines), [
    ['- Rules: 80%.', '- Small transformer: 96% but 90 ms. Too slow.'],
    ["Rules alone won't reach 95%."],
    ['Too slow at 90 ms.'],
  ]);
  const [section, sentence] = [picked.baseline[0], picked.baseline[1]];
  assert.deepEqual(section.source, { id: `page:${DESIGN_PAGE.url}`, kind: 'page', label: 'Design: new parser', url: DESIGN_PAGE.url });
  assert.equal(section.where, '"Context" on the page');
  assert.deepEqual(sentence.source, { id: 'P-2', kind: 'issue', label: 'P-2: Rules baseline', url: `${SITE}/browse/P-2` });
  assert.equal(sentence.where, 'a comment on P-2');
});

test('pickEvidence keeps each heading short and never quotes a sentence twice', () => {
  const epic = issue('P-1', 'Many', Array.from({ length: 8 }, (_, i) => `Unknown whether idea ${i} works.`).join(' '));
  const copy = issue('P-2', 'Copy', 'Unknown whether idea 0 works.', [], 'P-1');
  const long = issue('P-3', 'Long', `We tried ${'a very long approach '.repeat(30)}and it was too slow.`, [], 'P-1');
  const picked = pickEvidence({ epic, children: [copy, long], siteBase: SITE });
  assert.equal(picked.uncertainties.length, DRAFT_LIMITS.quotesPerHeading);
  assert.ok(!picked.uncertainties.some((quote) => quote.source.id === 'P-2'));
  const [longQuote] = picked.how;
  assert.ok(longQuote.lines[0].length <= DRAFT_LIMITS.sentenceChars);
  assert.ok(longQuote.lines[0].endsWith('…'));
});

test('buildDraft numbers sources per project and lists what is missing', () => {
  const draft = draftOf();
  assert.equal(draft.title, 'R&D claim draft: 1 January 2025 to 31 December 2025');
  assert.deepEqual(draft.projects.map((project) => project.epicKey), ['P-1', 'P-10']);
  const [first, second] = draft.projects;
  assert.deepEqual(first.footnotes.map((source) => source.id), [`page:${DESIGN_PAGE.url}`, 'P-2', 'P-1', 'P-3']);
  assert.deepEqual(first.labelled.direct.map((item) => [item.id, item.number]), [['P-2', 2], ['P-3', 4]]);
  assert.deepEqual(first.labelled.indirect, []);
  assert.deepEqual(first.approval, { by: 'Dana Lee', at: '2026-12-12T10:00:00.000Z' });
  assert.deepEqual(second.approval, { by: null, at: '2026-12-12T11:00:00.000Z' });
  assert.deepEqual(second.labelled.indirect.map((item) => [item.id, item.number]), [['P-11', 1]]);
  assert.deepEqual(draft.review.empty, [
    'P-1, heading 1 (main field)',
    'P-10, heading 1 (main field)',
    'P-10, heading 3 (advance)',
    'P-10, heading 4 (uncertainties)',
    'P-10, heading 5 (how)',
  ]);
  assert.deepEqual(draft.review.unread, ['P-10: the page "Private notes" could not be read (You do not have permission to see this page.)']);
  assert.deepEqual(draft.counts, { quotes: 10, footnotes: 5 });
  // P-11's "published work" is the only quote for P-10, under the baseline.
  assert.deepEqual(second.headings[1].quotes.map((quote) => quote.lines[0]), ['Read published work on pooling.']);
});

test('heading 5 and 6 lines come from the cost rules', () => {
  const [p1, p10] = costs().projects;
  assert.equal(indirectLine(p1), 'Qualifying indirect activities: no work item in this project is labelled indirect, so no indirect costs are included.');
  assert.equal(
    indirectLine(p10),
    'Qualifying indirect activities: 10 h on work items labelled indirect, £450 of staff costs, included in the figures under heading 6.'
  );
  assert.match(reliefLines(p1)[0], /^Staff costs in the claim period: £4,500 to £5,400, from 100 h to 120 h logged on work items labelled direct or indirect/);
  assert.match(reliefLines(p10)[0], /^Staff costs in the claim period: £4,050, from 90 h logged/);
  // The sentence about the low figure only appears when there are two figures.
  assert.match(reliefLines(p1)[0], /The low figure counts only labels given with high confidence\.$/);
  assert.doesNotMatch(reliefLines(p10)[0], /low figure/);
  assert.match(reliefLines(p1)[1], /^Staff costs only\. .* The type of relief and the amount to claim are for the company and its adviser to decide\.$/);
  assert.match(reliefLines(null)[0], /not among the projects the cost rules counted/);
});

test('renderDraft writes safe Confluence storage format with linked footnotes and no AI text', () => {
  const draft = draftOf();
  const html = renderDraft(draft, { today: new Date('2026-12-12T12:00:00Z') });
  assert.ok(html.startsWith('<ac:structured-macro ac:name="warning" ac:schema-version="1"><ac:rich-text-body>'));
  assert.ok(html.includes(`<strong>${escapeXml(DRAFT_WARNING)}</strong>`));
  assert.ok(html.includes('The page is put together by fixed rules, not by AI.'));
  assert.ok(html.includes('<li>P-10, heading 4 (uncertainties)</li>'));
  assert.ok(html.includes('could not be read, so nothing from them is quoted'));
  assert.equal((html.match(/<h2>/g) ?? []).length, 2);
  assert.equal((html.match(/<h3>/g) ?? []).length, 12);
  assert.ok(html.includes('<h2><a href="https://example.atlassian.net/browse/P-1">P-1: Smart parser</a></h2>'));
  assert.ok(html.includes('<h2><a href="https://example.atlassian.net/browse/P-10">P-10: Forecasts, short histories &amp; more</a></h2>'));
  assert.ok(html.includes('<h3>6. The tax relief you&#39;re claiming and the amount</h3>') || html.includes("<h3>6. The tax relief you're claiming and the amount</h3>"));
  // A sentence quote: the team's words in quotation marks, its footnote, and where it came from.
  assert.ok(html.includes('<li>“Baseline is 80%.”<sup><a href="https://example.atlassian.net/browse/P-2">[2]</a></sup> <em>(a comment on P-2)</em></li>'));
  // A page section quote, escaped, with the footnote on its last line.
  assert.ok(html.includes('<p>Rules matched 80% of items &amp; took 2 ms.<sup><a href="https://example.atlassian.net/wiki/spaces/P/pages/1/Design">[1]</a></sup></p>'));
  assert.ok(html.includes('<em>The team approved R&amp;D Claim Agent&#39;s assessment of this project: Dana Lee, 12 December 2026.</em>') || html.includes("<em>The team approved R&amp;D Claim Agent's assessment of this project: Dana Lee, 12 December 2026.</em>"));
  assert.ok(html.includes('<li><a href="https://example.atlassian.net/wiki/spaces/P/pages/1/Design">Design: new parser (Confluence page)</a></li>'));
  assert.ok(html.includes('Made on 12 December 2026 with the Create form draft button'));
  // The agent's reasons and summaries stay out: only labels and the team's own words go in.
  assert.doesNotMatch(html, /SECRET/);
  assert.doesNotMatch(html, /&(?!amp;|lt;|gt;|quot;|#39;)/);
  assert.doesNotMatch(html, /<(?!\/?(?:ac:structured-macro|ac:rich-text-body|p|strong|em|ul|ol|li|h[234]|a|sup|blockquote)\b)/);
});

test('draftSummary is what the Costs tab shows', () => {
  const draft = draftOf();
  const summary = draftSummary({ draft, page: { title: draft.title, url: `${SITE}/wiki/x`, action: 'created', version: 1, extra: 1 }, spaceKey: 'P' });
  assert.deepEqual(summary, {
    page: { title: draft.title, url: `${SITE}/wiki/x`, action: 'created', version: 1 },
    confluenceSpace: 'P',
    projects: [
      { epicKey: 'P-1', quotes: 9, sources: 4 },
      { epicKey: 'P-10', quotes: 1, sources: 1 },
    ],
    emptyHeadings: draft.review.empty,
    unreadPages: draft.review.unread,
  });
});
