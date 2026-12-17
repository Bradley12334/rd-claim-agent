/**
 * The form draft: a Confluence page that lays the team's own records out
 * under the six headings HMRC's published guidance gives for the Additional
 * Information Form, one section for each project the cost rules chose.
 *
 * A person makes it with the "Create form draft" button on the Costs tab of
 * the R&D claim page. Nothing here is written by AI: under each heading the
 * page quotes, word for word, the parts of the team's Jira and Confluence
 * records that may help with it, each linked to where it came from, and the
 * sixth heading gets the Costs tab's figures. The team and its adviser write
 * the answers. The Rovo agent has no part in this page.
 *
 * Pure functions with no Forge imports, so they can be unit tested. The
 * createFormDraft resolver (src/index.js) reads Jira and Confluence and
 * writes the page.
 */
import { AIF_GUIDANCE_URL, STAFF_COSTS_ONLY, formatHours, formatPercent, formatPounds } from './costs.js';
import { FAILED_APPROACH_PHRASES, UNCERTAINTY_PHRASES, findPhrase, longDay, normaliseForMatch } from './checks.js';
import { adfToText, storageToText } from './lib/text.js';

/**
 * The first five headings of the form, in HMRC's words and order
 * (https://www.gov.uk/guidance/submit-detailed-information-before-you-claim-research-and-development-rd-tax-relief).
 *
 *   sections: page headings whose section is quoted under this heading
 *   phrases:  phrases that pick out a sentence of a work item's description
 *             or comments for this heading
 */
export const FORM_HEADINGS = [
  {
    id: 'field',
    short: 'main field',
    title: 'The main field of science or technology',
    sections: /\b(field|discipline|domain)\b/,
    phrases: [],
  },
  {
    id: 'baseline',
    short: 'baseline',
    title: 'The baseline level of science or technology that the company planned to advance',
    sections: /\b(context|background|baseline|current state|starting point|state of the art|what we knew|what we know)\b/,
    phrases: ['baseline', 'state of the art', 'off the shelf', 'off-the-shelf', 'existing approach', 'existing models', 'published', 'best available'],
  },
  {
    id: 'advance',
    short: 'advance',
    title: 'The advance in scientific or technological knowledge that the company aims to achieve',
    sections: /\b(goals?|aims?|objectives?|targets?|what we want|success criteria|advance)\b/,
    phrases: ['goal', 'target', 'we aim', 'we want to', 'for the first time', 'no one has', 'nobody has'],
  },
  {
    id: 'uncertainties',
    short: 'uncertainties',
    title: 'The scientific or technological uncertainties that the company faced',
    sections: /(what we (did not|didn't|don't|do not) know|uncertaint|unknowns?\b|open questions?|hypothes|still open)/,
    phrases: UNCERTAINTY_PHRASES,
  },
  {
    id: 'how',
    short: 'how',
    title: 'How your project seeks to overcome these uncertainties',
    sections: /\b(approach|approaches|tried|experiments?|method|methods|results?|findings?|hard parts|how we)\b/,
    phrases: [...FAILED_APPROACH_PHRASES, 'we tried', 'tested', 'experiment', 'prototype', 'measured'],
  },
];

/** The sixth heading, which the Costs tab's figures fill. */
export const RELIEF_HEADING = "The tax relief you're claiming and the amount";

/** The first words of the warning panel at the top of the page. */
export const DRAFT_WARNING = 'Draft from Jira and Confluence evidence. A qualified person must review this before it is filed.';

/** What the page says about its quotes. */
export const QUOTES_NOTE =
  "Under each heading this page quotes, word for word, the parts of the team's records in Jira and Confluence that may help " +
  'with it, each linked to where it came from. The page is put together by fixed rules, not by AI. The team and its adviser ' +
  'write the answers.';

/** Limits that keep the page readable. */
export const DRAFT_LIMITS = { quotesPerHeading: 4, sectionChars: 700, sentenceChars: 320 };

/* ------------------------------------------------------------------ */
/* Text helpers                                                        */
/* ------------------------------------------------------------------ */

/** "FL-1", "FL-1 and FL-10" or "FL-1, FL-10 and FL-40". */
export function listWords(items) {
  const list = [...items];
  if (list.length <= 1) return list.join('');
  return `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`;
}

/** "R&D claim draft: 1 January 2025 to 31 December 2025". */
export function draftTitle(period) {
  return `R&D claim draft: ${longDay(period.start)} to ${longDay(period.end)}`;
}

/** Escapes text for XHTML: &, <, > and quotes. */
export function escapeXml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Shortens text at a word, with an ellipsis. */
function shorten(text, max) {
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), max * 0.6)).trimEnd()}…`;
}

/**
 * The sentences of a plain text, such as a description or a comment. Lines
 * are kept apart, list markers are dropped, and a sentence ends at . ! or ?
 * followed by a space and a capital letter, digit or quote.
 */
export function sentencesOf(text) {
  return String(text ?? '')
    .split(/\n+/)
    .map((line) => line.replace(/^\s*(?:[-*•]|\d+\.)\s+/, '').trim())
    .filter((line) => line && !line.startsWith('#'))
    .flatMap((line) => line.split(/(?<=[.!?])\s+(?=["“‘(A-Z0-9£$])/))
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence.split(/\s+/).length >= 3);
}

/**
 * A page's text (from storageToText) split at its headings:
 * [{ heading, lines }], where lines keep list items as "- item".
 */
export function pageSections(text) {
  const sections = [];
  let current = null;
  for (const raw of String(text ?? '').split('\n')) {
    const line = raw.trim();
    const heading = line.match(/^#{1,6}\s+(.*)$/);
    if (heading) {
      current = { heading: heading[1].trim(), lines: [] };
      sections.push(current);
    } else if (line && current) {
      current.lines.push(line);
    }
  }
  return sections.filter((section) => section.lines.length);
}

/** The form heading a page section belongs under, from the section's own heading, or null. */
export function headingForSection(title) {
  const words = normaliseForMatch(title);
  // Uncertainty first: "What we did not know" must not count as "what we know".
  const order = ['uncertainties', 'how', 'advance', 'baseline', 'field'];
  for (const id of order) {
    const heading = FORM_HEADINGS.find((item) => item.id === id);
    if (heading.sections.test(words)) return id;
  }
  return null;
}

/** The form heading a sentence from Jira belongs under, by its phrases, or null. */
export function headingForSentence(sentence) {
  const order = ['uncertainties', 'how', 'baseline', 'advance'];
  for (const id of order) {
    const heading = FORM_HEADINGS.find((item) => item.id === id);
    if (heading.phrases.length && findPhrase(sentence, heading.phrases)) return id;
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* Picking the evidence                                                */
/* ------------------------------------------------------------------ */

/** A work item as a source: its key and summary, linked. */
export function issueSource(issue, siteBase) {
  return {
    id: issue.key,
    kind: 'issue',
    label: `${issue.key}: ${issue.fields?.summary ?? ''}`.trim(),
    url: `${siteBase || ''}/browse/${issue.key}`,
  };
}

/** A Confluence page as a source. */
export function pageSource(page) {
  return { id: `page:${page.url}`, kind: 'page', label: page.title, url: page.url };
}

/**
 * The quotes for one project, by form heading:
 * { field: [quote], baseline: [...], ... }, where a quote is
 * { kind: 'section' | 'sentence', lines, where, source }.
 *
 *   epic, children: Jira issues with description and comments
 *   pages:          the epic's linked pages as { title, url, storage }
 *
 * Page sections come first, in page order, then sentences from the epic and
 * its work items, in key order. A sentence goes under one heading at most,
 * the same sentence is never quoted twice, and each heading holds at most
 * DRAFT_LIMITS.quotesPerHeading quotes.
 */
export function pickEvidence({ epic, children = [], pages = [], siteBase = '' }) {
  const picked = Object.fromEntries(FORM_HEADINGS.map((heading) => [heading.id, []]));
  const seen = new Set();
  const add = (id, quote) => {
    const key = normaliseForMatch(quote.lines.join(' '));
    if (picked[id].length >= DRAFT_LIMITS.quotesPerHeading || seen.has(key)) return;
    seen.add(key);
    picked[id].push(quote);
  };

  for (const page of pages) {
    if (!page?.storage || !page.url) continue;
    for (const section of pageSections(storageToText(page.storage))) {
      const id = headingForSection(section.heading);
      if (!id) continue;
      const lines = [];
      let length = 0;
      for (const line of section.lines) {
        if (length + line.length > DRAFT_LIMITS.sectionChars && lines.length) {
          lines.push('…');
          break;
        }
        lines.push(shorten(line, DRAFT_LIMITS.sectionChars));
        length += line.length;
      }
      add(id, { kind: 'section', lines, where: `"${section.heading}" on the page`, source: pageSource(page) });
    }
  }

  for (const issue of [epic, ...children]) {
    if (!issue?.key) continue;
    const texts = [
      { text: adfToText(issue.fields?.description), where: `the description of ${issue.key}` },
      ...(issue.fields?.comment?.comments ?? []).map((comment) => ({ text: adfToText(comment.body), where: `a comment on ${issue.key}` })),
    ];
    for (const { text, where } of texts) {
      for (const sentence of sentencesOf(text)) {
        const id = headingForSentence(sentence);
        if (id) add(id, { kind: 'sentence', lines: [shorten(sentence, DRAFT_LIMITS.sentenceChars)], where, source: issueSource(issue, siteBase) });
      }
    }
  }
  return picked;
}

/* ------------------------------------------------------------------ */
/* The draft                                                           */
/* ------------------------------------------------------------------ */

/**
 * Builds the draft for the projects the cost rules chose.
 *
 *   projects: [{ epic, children, pages, record, decision }] in the order of
 *             costs.chosen.keys; record is the saved assessment and decision
 *             the team's current decision on it
 *   costs:    calculateCosts' result
 *   period:   the saved claim period { start, end }
 *   siteBase: such as https://example.atlassian.net, for work item links
 *   names:    { [accountId]: current name } of the people who approved, looked
 *             up when the draft is made (decisions keep account IDs only)
 *
 * Returns { title, period, rule, chosen, projects, review, counts }, where
 * review.empty lists the headings with nothing picked out and review.unread
 * the linked pages that couldn't be read.
 */
export function buildDraft({ projects, costs, period, siteBase = '', names = {} }) {
  const figuresOf = new Map(costs.projects.map((project) => [project.key, project]));
  const review = { empty: [], unread: [] };
  const counts = { quotes: 0, footnotes: 0 };

  const drafted = projects.map(({ epic, children = [], pages = [], record = null, decision = null }) => {
    const footnotes = [];
    const numberOf = (source) => {
      let index = footnotes.findIndex((item) => item.id === source.id);
      if (index === -1) index = footnotes.push(source) - 1;
      return index + 1;
    };
    for (const page of pages) {
      if (page?.error) review.unread.push(`${epic.key}: the page "${page.title || page.url}" could not be read (${page.error})`);
    }
    const picked = pickEvidence({ epic, children, pages, siteBase });
    const headings = FORM_HEADINGS.map((heading, index) => {
      const quotes = picked[heading.id].map((quote) => ({ ...quote, number: numberOf(quote.source) }));
      counts.quotes += quotes.length;
      if (!quotes.length) review.empty.push(`${epic.key}, heading ${index + 1} (${heading.short})`);
      return { heading, quotes };
    });

    // Work items by the labels in the assessment the team approved.
    const childByKey = new Map(children.map((child) => [child.key, child]));
    const labelled = { direct: [], indirect: [] };
    for (const item of record?.issueLabels ?? []) {
      const child = childByKey.get(item.key);
      if (child && labelled[item.label]) labelled[item.label].push({ ...issueSource(child, siteBase), number: numberOf(issueSource(child, siteBase)) });
    }

    counts.footnotes += footnotes.length;
    return {
      epicKey: epic.key,
      summary: epic.fields?.summary ?? '',
      epicUrl: issueSource(epic, siteBase).url,
      figures: figuresOf.get(epic.key) ?? null,
      approval:
        decision?.decision === 'approved'
          ? { by: names[decision.decidedBy] || decision.decidedByName || null, at: decision.decidedAt || null }
          : null,
      headings,
      labelled,
      footnotes,
    };
  });

  return { title: draftTitle(period), period, rule: costs.rule, chosen: costs.chosen, projects: drafted, review, counts };
}

/* ------------------------------------------------------------------ */
/* Confluence storage format                                           */
/* ------------------------------------------------------------------ */

/** A link, or plain text when there is no address. */
function link(url, text) {
  return url ? `<a href="${escapeXml(url)}">${escapeXml(text)}</a>` : escapeXml(text);
}

/** A footnote number as a superscript link to its source. */
function footnote(number, url) {
  return `<sup>${link(url, `[${number}]`)}</sup>`;
}

/** A range of two figures, or one when they are the same. */
function range(low, high, format) {
  return low === high ? format(high) : `${format(low)} to ${format(high)}`;
}

/** The line under heading 5 about qualifying indirect activities, from the cost rules. */
export function indirectLine(figures) {
  const indirect = figures?.indirect;
  if (!indirect || !(indirect.hoursHigh > 0)) {
    return 'Qualifying indirect activities: no work item in this project is labelled indirect, so no indirect costs are included.';
  }
  return (
    `Qualifying indirect activities: ${range(indirect.hoursLow, indirect.hoursHigh, formatHours)} on work items labelled indirect, ` +
    `${range(indirect.costLowPence, indirect.costHighPence, formatPounds)} of staff costs, included in the figures under heading 6.`
  );
}

/** The text under heading 6, from the cost rules. */
export function reliefLines(figures) {
  if (!figures) return ['No figures: this project is not among the projects the cost rules counted.'];
  const twoFigures = figures.costLowPence !== figures.costHighPence || figures.hoursLow !== figures.hoursHigh;
  return [
    `Staff costs in the claim period: ${range(figures.costLowPence, figures.costHighPence, formatPounds)}, from ` +
      `${range(figures.hoursLow, figures.hoursHigh, formatHours)} logged on work items labelled direct or indirect, at the hourly ` +
      'rates saved on the Settings tab of the R&D claim page.' +
      (twoFigures ? ' The low figure counts only labels given with high confidence.' : ''),
    `${STAFF_COSTS_ONLY} The type of relief and the amount to claim are for the company and its adviser to decide.`,
  ];
}

/** One quote: a page section as a block quote, or a sentence as a list item. */
function renderQuote(quote) {
  const mark = footnote(quote.number, quote.source.url);
  if (quote.kind === 'sentence') {
    return `<li>“${escapeXml(quote.lines[0])}”${mark} <em>${escapeXml(`(${quote.where})`)}</em></li>`;
  }
  const blocks = [];
  let list = [];
  const flush = () => {
    if (list.length) blocks.push(`<ul>${list.map((item) => `<li>${item}</li>`).join('')}</ul>`);
    list = [];
  };
  quote.lines.forEach((line, index) => {
    const last = index === quote.lines.length - 1;
    const text = escapeXml(line.replace(/^-\s+/, '')) + (last ? mark : '');
    if (/^-\s+/.test(line)) list.push(text);
    else {
      flush();
      blocks.push(`<p>${text}</p>`);
    }
  });
  flush();
  return `<blockquote><p><em>${escapeXml(`${quote.source.label}, ${quote.where.replace(/ on the page$/, '')}:`)}</em></p>${blocks.join('')}</blockquote>`;
}

/** A list of work items, with footnote links. */
function renderItems(items) {
  return `<ul>${items.map((item) => `<li>${link(item.url, item.label)}${footnote(item.number, item.url)}</li>`).join('')}</ul>`;
}

/**
 * The whole page in Confluence storage format (XHTML): the warning panel, a
 * short introduction, then for each project its six headings and sources.
 */
export function renderDraft(draft, { today = new Date() } = {}) {
  const madeOn = longDay(today.toISOString().slice(0, 10));
  const { empty, unread } = draft.review;
  const list = (items) => `<ul>${items.map((item) => `<li>${escapeXml(item)}</li>`).join('')}</ul>`;
  const panel =
    '<ac:structured-macro ac:name="warning" ac:schema-version="1"><ac:rich-text-body>' +
    `<p><strong>${escapeXml(DRAFT_WARNING)}</strong></p>` +
    `<p>${escapeXml(QUOTES_NOTE)}</p>` +
    (empty.length
      ? `<p>${escapeXml(`Nothing in the records was picked out for ${empty.length === 1 ? 'this heading' : `these ${empty.length} headings`}, so the team writes ${empty.length === 1 ? 'it' : 'them'} from scratch:`)}</p>${list(empty)}`
      : '') +
    (unread.length ? `<p>${escapeXml('These linked pages could not be read, so nothing from them is quoted:')}</p>${list(unread)}` : '') +
    '</ac:rich-text-body></ac:structured-macro>';

  const keys = draft.projects.map((project) => project.epicKey);
  const share =
    draft.chosen?.shareHigh !== undefined ? ` Together they account for ${formatPercent(draft.chosen.shareHigh)} of the staff costs on the high figure.` : '';
  const intro =
    `<p>${escapeXml(
      `Claim period: ${longDay(draft.period.start)} to ${longDay(draft.period.end)}. This page covers ${listWords(keys)}, the ` +
        `projects the Costs tab of the R&D claim page chose from the ones the team approved.${share} ${draft.rule?.text ?? ''}`
    ).trim()} ${escapeXml('The headings and this rule come from')} ${link(AIF_GUIDANCE_URL, "HMRC's guidance on the Additional Information Form")}.</p>` +
    `<p>${escapeXml('Each number in square brackets links to the work item or Confluence page a quote comes from. Making the draft again adds a new version of this page.')}</p>`;

  const sections = draft.projects.map((project) => {
    const approval = project.approval
      ? `<p><em>${escapeXml(
          `The team approved R&D Claim Agent's assessment of this project${project.approval.by ? `: ${project.approval.by}` : ''}` +
            `${project.approval.at ? `, ${longDay(project.approval.at.slice(0, 10))}` : ''}.`
        )}</em></p>`
      : '';
    const headings = project.headings.map(({ heading, quotes }, index) => {
      const pageQuotes = quotes.filter((quote) => quote.kind === 'section').map(renderQuote).join('');
      const sentences = quotes.filter((quote) => quote.kind === 'sentence');
      const body =
        pageQuotes + (sentences.length ? `<ul>${sentences.map(renderQuote).join('')}</ul>` : '') ||
        `<p><em>${escapeXml('Nothing in the records was picked out for this heading.')}</em></p>`;
      let extra = '';
      if (heading.id === 'how') {
        if (project.labelled.direct.length) extra += `<p>${escapeXml('Work items labelled direct in the assessment the team approved:')}</p>${renderItems(project.labelled.direct)}`;
        if (project.labelled.indirect.length) extra += `<p>${escapeXml('Work items labelled indirect:')}</p>${renderItems(project.labelled.indirect)}`;
        extra += `<p><em>${escapeXml(indirectLine(project.figures))}</em></p>`;
      }
      return `<h3>${escapeXml(`${index + 1}. ${heading.title}`)}</h3>${body}${extra}`;
    });
    const relief = `<h3>${escapeXml(`6. ${RELIEF_HEADING}`)}</h3>${reliefLines(project.figures).map((line) => `<p>${escapeXml(line)}</p>`).join('')}`;
    const sources = project.footnotes.length
      ? `<ol>${project.footnotes.map((source) => `<li>${link(source.url, source.kind === 'page' ? `${source.label} (Confluence page)` : source.label)}</li>`).join('')}</ol>`
      : `<p>${escapeXml('No sources.')}</p>`;
    return (
      `<h2>${link(project.epicUrl, `${project.epicKey}: ${project.summary}`)}</h2>${approval}${headings.join('')}${relief}` +
      `<h4>${escapeXml(`Sources for ${project.epicKey}`)}</h4>${sources}`
    );
  });

  const footer = `<p><em>${escapeXml(
    `Made on ${madeOn} with the Create form draft button on the R&D claim page, from the team's records in Jira and Confluence. ` +
      'The team and its adviser decide. A qualified person must review this before anything is filed.'
  )}</em></p>`;

  return `${panel}${intro}${sections.join('')}${footer}`;
}

/** What the Costs tab shows after making the draft. */
export function draftSummary({ draft, page, spaceKey }) {
  return {
    page: { title: page.title, url: page.url, action: page.action, version: page.version },
    confluenceSpace: spaceKey,
    projects: draft.projects.map((project) => ({
      epicKey: project.epicKey,
      quotes: project.headings.reduce((sum, heading) => sum + heading.quotes.length, 0),
      sources: project.footnotes.length,
    })),
    emptyHeadings: draft.review.empty,
    unreadPages: draft.review.unread,
  };
}
