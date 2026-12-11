/**
 * The draft of the answers HMRC's Additional Information Form asks for: the
 * agent's answers for each project, laid out as a Confluence page under the
 * headings HMRC's published guidance gives, with every source as a numbered
 * footnote that links to the work item or page.
 *
 * Pure functions with no Forge imports, so they can be unit tested. The
 * draft-form action (src/actions.js) reads Jira and Confluence and writes
 * the page; everything here only shapes text.
 *
 * The page is a draft for the team and its adviser to edit. It never files
 * anything, and its first lines say a qualified person must review it.
 */
import { cleanKey, isIssueKey } from './lib/projectKey.js';
import { AIF_GUIDANCE_URL, STAFF_COSTS_ONLY, formatHours, formatPercent, formatPounds } from './costs.js';
import { longDay } from './checks.js';

/**
 * The first five headings of the form, in HMRC's words and order
 * (https://www.gov.uk/guidance/submit-detailed-information-before-you-claim-research-and-development-rd-tax-relief).
 * id is the name of the answer in answersJson.
 */
export const ANSWER_HEADINGS = [
  { id: 'field', short: 'main field', title: 'The main field of science or technology' },
  { id: 'baseline', short: 'baseline', title: 'The baseline level of science or technology that the company planned to advance' },
  { id: 'advance', short: 'advance', title: 'The advance in scientific or technological knowledge that the company aims to achieve' },
  { id: 'uncertainties', short: 'uncertainties', title: 'The scientific or technological uncertainties that the company faced' },
  { id: 'how', short: 'how', title: 'How your project seeks to overcome these uncertainties' },
];

/** The sixth heading, which the app fills from the cost rules. */
export const RELIEF_HEADING = "The tax relief you're claiming and the amount";

/** The first words of the warning panel at the top of the page. */
export const DRAFT_WARNING = 'Draft from Jira and Confluence evidence. A qualified person must review this before it is filed.';

/** Limits that keep a page readable and a request small. */
export const FORM_LIMITS = { maxAnswerChars: 6000, maxProjects: 10, maxListed: 25 };

const EXAMPLE =
  '[{"epicKey":"ABC-1","field":"...","baseline":"...","advance":"...","uncertainties":"...","how":"..."}], ' +
  'every sentence ending with its sources in square brackets, such as [ABC-4, ABC-7]';

/** The other names an answer may come under, written lower case without spaces or punctuation. */
const ANSWER_NAMES = {
  field: ['field', 'mainfield', 'fieldofscienceortechnology', 'mainfieldofscienceortechnology'],
  baseline: ['baseline', 'baselinelevel'],
  advance: ['advance', 'advanceinknowledge'],
  uncertainties: ['uncertainties', 'uncertainty'],
  how: ['how', 'howovercome', 'overcome', 'howtoovercome', 'howitseekstoovercometheseuncertainties'],
};

/* ------------------------------------------------------------------ */
/* Reading answersJson                                                 */
/* ------------------------------------------------------------------ */

/** "FL-1", "FL-1 and FL-10" or "FL-1, FL-10 and FL-40". */
export function listWords(items) {
  const list = [...items];
  if (list.length <= 1) return list.join('');
  return `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`;
}

/** Models often wrap JSON in a Markdown code fence. This takes it off. */
function stripCodeFence(text) {
  return text
    .trim()
    .replace(/^```[a-z]*\s*/i, '')
    .replace(/\s*```$/, '')
    .trim();
}

/** An answer as text: a string, or a list of sentences or paragraphs. */
function answerText(value) {
  if (typeof value === 'string') return value.trim();
  if (Array.isArray(value)) return value.filter((part) => typeof part === 'string').map((part) => part.trim()).filter(Boolean).join('\n');
  return '';
}

/**
 * Checks the agent's answers: one entry per project, with an answer for each
 * of the five headings, for exactly the projects the cost rules chose.
 *
 *   input:      answersJson as the agent sent it (text, or already parsed)
 *   chosenKeys: the epics calculate-costs says the form must describe
 *
 * Returns { ok: true, projects: [{ epicKey, answers: { field, ... } }] } in
 * the order of chosenKeys, or { ok: false, error } saying what to fix.
 */
export function parseAnswers(input, { chosenKeys = [] } = {}) {
  const fail = (error) => ({ ok: false, error: `Nothing was written: ${error}` });
  let value = input;
  if (value === undefined || value === null || (typeof value === 'string' && !value.trim())) {
    return fail(`answersJson is empty. Send a JSON array with one entry per project, like ${EXAMPLE}.`);
  }
  if (typeof value === 'string') {
    try {
      value = JSON.parse(stripCodeFence(value));
    } catch (err) {
      return fail(`answersJson is not valid JSON (${err.message}). Send a JSON array like ${EXAMPLE}.`);
    }
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    value = Array.isArray(value.projects) ? value.projects : Array.isArray(value.answers) ? value.answers : [value];
  }
  if (!Array.isArray(value) || !value.length) {
    return fail(`answersJson must be a JSON array with one entry per project, like ${EXAMPLE}.`);
  }
  if (value.length > FORM_LIMITS.maxProjects) {
    return fail(`answersJson has ${value.length} projects. The form describes at most ${FORM_LIMITS.maxProjects}.`);
  }

  const projects = [];
  for (const [index, entry] of value.entries()) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      return fail(`entry ${index + 1} of answersJson is not an object like ${EXAMPLE}.`);
    }
    const epicKey = cleanKey(entry.epicKey ?? entry.key ?? entry.epic);
    if (!isIssueKey(epicKey)) return fail(`entry ${index + 1} of answersJson has no epicKey, such as ABC-1.`);
    if (projects.some((project) => project.epicKey === epicKey)) {
      return fail(`answersJson has two entries for ${epicKey}. Send one entry per project.`);
    }

    const byName = new Map(Object.entries(entry).map(([name, text]) => [name.toLowerCase().replace(/[^a-z]/g, ''), text]));
    const answers = {};
    const missing = [];
    for (const heading of ANSWER_HEADINGS) {
      const text = ANSWER_NAMES[heading.id].map((name) => answerText(byName.get(name))).find(Boolean) ?? '';
      if (!text) missing.push(heading.id);
      else if (text.length > FORM_LIMITS.maxAnswerChars) {
        return fail(`the ${heading.id} answer for ${epicKey} is ${text.length} characters. Keep each answer under ${FORM_LIMITS.maxAnswerChars}.`);
      }
      answers[heading.id] = text;
    }
    if (missing.length) {
      return fail(
        `${epicKey} has no ${listWords(missing)} answer. Give all five (field, baseline, advance, uncertainties, how), ` +
          'and write "Not enough evidence." under a heading the records don\'t support.'
      );
    }
    projects.push({ epicKey, answers });
  }

  const keys = projects.map((project) => project.epicKey);
  const notChosen = keys.filter((key) => !chosenKeys.includes(key));
  if (notChosen.length) {
    return fail(
      `calculate-costs did not choose ${listWords(notChosen)} for the form. The form must describe ` +
        `${listWords(chosenKeys)}: send answers for exactly those projects.`
    );
  }
  const missingProjects = chosenKeys.filter((key) => !keys.includes(key));
  if (missingProjects.length) {
    return fail(
      `there are no answers for ${listWords(missingProjects)}. The form must describe ${listWords(chosenKeys)}, and ` +
        'draft-form writes them all on one page, so send answers for every one of them in a single call.'
    );
  }
  return { ok: true, projects: chosenKeys.map((key) => projects.find((project) => project.epicKey === key)) };
}

/* ------------------------------------------------------------------ */
/* Sentences and their citations                                       */
/* ------------------------------------------------------------------ */

/** A citation: square brackets around work item keys or page titles. */
const CITATION = /\[([^[\]\n]{1,400})\]/g;

/** Words that end in a full stop without ending the sentence. */
const ABBREVIATIONS = new Set(['e.g', 'i.e', 'etc', 'vs', 'cf', 'approx', 'incl', 'no', 'fig', 'mr', 'mrs', 'ms', 'dr', 'inc', 'ltd', 'co', 'st']);

/** Splits a paragraph into text and citations, in order: [{ text } or { cite }]. */
function tokens(paragraph) {
  const list = [];
  let last = 0;
  for (const match of paragraph.matchAll(CITATION)) {
    if (match.index > last) list.push({ text: paragraph.slice(last, match.index) });
    list.push({ cite: match[1] });
    last = match.index + match[0].length;
  }
  if (last < paragraph.length) list.push({ text: paragraph.slice(last) });
  return list;
}

/**
 * Splits a run of text at the ends of sentences: after . ! or ? (and any
 * closing quote or bracket) followed by a space or the end of the text.
 * Returns [{ text, ends }], where ends says the piece finishes a sentence.
 */
function sentencePieces(text) {
  const pieces = [];
  const ending = /[.!?]+["'”’)]*(?=\s|$)/g;
  let start = 0;
  for (const match of text.matchAll(ending)) {
    const word = (text.slice(start, match.index).match(/([A-Za-z.]+)$/)?.[1] ?? '').toLowerCase().replace(/\.+$/, '');
    if (match[0] === '.' && ABBREVIATIONS.has(word)) continue;
    const end = match.index + match[0].length;
    pieces.push({ text: text.slice(start, end), ends: true });
    start = end;
  }
  if (start < text.length) pieces.push({ text: text.slice(start), ends: false });
  return pieces;
}

/**
 * The sentences of one paragraph, each with its parts in order:
 * [{ parts: [{ text } or { cite }] }]. A citation belongs to the sentence it
 * follows, whether it comes before the full stop ("... target [ABC-4].") or
 * after it ("... target. [ABC-4]").
 */
export function splitSentences(paragraph) {
  const sentences = [];
  let open = null; // the sentence still being written
  const start = () => {
    const sentence = { parts: [] };
    sentences.push(sentence);
    return sentence;
  };
  for (const token of tokens(paragraph)) {
    if (token.cite !== undefined) {
      const sentence = open ?? sentences[sentences.length - 1] ?? (open = start());
      sentence.parts.push({ cite: token.cite });
      continue;
    }
    for (const piece of sentencePieces(token.text)) {
      if (!piece.text.trim()) continue;
      const sentence = open ?? start();
      sentence.parts.push({ text: piece.text });
      open = piece.ends ? null : sentence;
    }
  }
  return sentences;
}

/** The words of a sentence without its citations, on one line. */
export function sentenceText(sentence) {
  return sentence.parts
    .filter((part) => part.text !== undefined)
    .map((part) => part.text)
    .join('')
    .replace(/\s+([.,;:!?])/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

/** True for a sentence that says the evidence doesn't support an answer. */
export function isEvidenceGap(text) {
  return /^not enough evidence\b/i.test(String(text).trim());
}

/** Lower case, straight quotes and single spaces, for matching titles. */
function forMatching(text) {
  return String(text ?? '')
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/** Words that may sit in a citation next to a source without naming one. */
const FILLER = /\b(the|a|an|and|or|also|see|in|on|of|from|to|confluence|jira|page|pages|work|items?|epic|comments?|description|worklogs?|summary|section|heading)\b/g;

/**
 * Reads the sources in one citation, such as "ABC-4, ABC-7" or
 * "ABC-4; Design: new parser". Page titles are found first, longest first,
 * so a title holding a comma or a colon is taken whole.
 *
 * Returns { refs: [source], unknown: [text] } with refs in the order they
 * appear. A source is { id, kind: 'issue' | 'page', label, url, epicKeys }.
 * unknown holds keys that aren't work items in the space, and any other words
 * when the brackets name no source at all.
 */
export function readCitation(content, sources) {
  let rest = ` ${forMatching(content)} `;
  const found = [];
  const blank = (at, length) => {
    rest = rest.slice(0, at) + ' '.repeat(length) + rest.slice(at + length);
  };

  for (const page of sources.pagesForMatching) {
    for (const title of page.matchTitles) {
      const at = rest.indexOf(title);
      if (at === -1) continue;
      found.push({ at, source: page.source });
      blank(at, title.length);
      break;
    }
  }

  const unknown = [];
  for (const match of rest.matchAll(/\b([a-z][a-z0-9_]*-\d+)\b/g)) {
    const key = match[1].toUpperCase();
    const issue = sources.issues.get(key);
    if (issue) found.push({ at: match.index, source: issue });
    else unknown.push(key);
  }
  rest = rest.replace(/\b[a-z][a-z0-9_]*-\d+\b/g, ' ');

  const leftovers = [];
  let offset = 0;
  for (const piece of rest.split(/[;,]/)) {
    const at = offset;
    offset += piece.length + 1;
    const words = piece.replace(/["']/g, ' ').replace(/\s+/g, ' ').trim();
    if (words.replace(FILLER, ' ').replace(/[^a-z]/g, '').length < 3) continue;
    // A shortened title, such as one without its "Design:" prefix.
    const page = words.length >= 10 ? sources.pagesForMatching.find((candidate) => candidate.matchTitles.some((title) => title.includes(words))) : null;
    if (page) found.push({ at, source: page.source });
    else leftovers.push(words);
  }
  // Other words only matter when nothing in the brackets named a source:
  // next to a source they are usually a qualifier, such as "section Results".
  if (!found.length) unknown.push(...leftovers);

  found.sort((a, b) => a.at - b.at);
  const refs = [];
  for (const { source } of found) if (!refs.includes(source)) refs.push(source);
  return { refs, unknown };
}

/**
 * Everything an answer may cite: the work items of every epic in the space
 * and the Confluence pages linked to the epics.
 *
 *   epics, children: as Jira returned them (children carry fields.parent)
 *   pagesByEpic:     { [epicKey]: [{ title, url, otherTitles }] }
 *   siteBase:        such as https://example.atlassian.net, for work item links
 */
export function buildSources({ epics = [], children = [], pagesByEpic = {}, siteBase = '' }) {
  const issueUrl = (key) => `${siteBase || ''}/browse/${key}`;
  const issues = new Map();
  for (const epic of epics) {
    issues.set(epic.key, { id: epic.key, kind: 'issue', label: `${epic.key}: ${epic.fields?.summary ?? ''}`.trim(), url: issueUrl(epic.key), epicKeys: [epic.key] });
  }
  for (const child of children) {
    const epicKey = child?.fields?.parent?.key;
    issues.set(child.key, {
      id: child.key,
      kind: 'issue',
      label: `${child.key}: ${child.fields?.summary ?? ''}`.trim(),
      url: issueUrl(child.key),
      epicKeys: epicKey ? [epicKey] : [],
    });
  }

  const pages = new Map(); // url -> page entry
  for (const [epicKey, list] of Object.entries(pagesByEpic)) {
    for (const page of list ?? []) {
      if (!page?.url) continue;
      if (!pages.has(page.url)) {
        pages.set(page.url, { source: { id: `page:${page.url}`, kind: 'page', label: page.title, url: page.url, epicKeys: [] }, titles: new Set() });
      }
      const entry = pages.get(page.url);
      entry.source.epicKeys.push(epicKey);
      for (const title of [page.title, ...(page.otherTitles ?? [])]) if (forMatching(title).length >= 3) entry.titles.add(forMatching(title));
    }
  }
  const pagesForMatching = [...pages.values()]
    .map((entry) => ({ source: entry.source, matchTitles: [...entry.titles].sort((a, b) => b.length - a.length) }))
    .sort((a, b) => (b.matchTitles[0]?.length ?? 0) - (a.matchTitles[0]?.length ?? 0));

  return { issues, pagesForMatching };
}

/* ------------------------------------------------------------------ */
/* The draft                                                           */
/* ------------------------------------------------------------------ */

/** "R&D claim draft: 1 January 2025 to 31 December 2025". */
export function draftTitle(period) {
  return `R&D claim draft: ${longDay(period.start)} to ${longDay(period.end)}`;
}

/** A sentence shortened for a list in the warning panel. */
function quote(text, max = 220) {
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

/**
 * Builds the draft from the checked answers and the cost rules' result.
 *
 *   projects: from parseAnswers
 *   costs:    calculateCosts' result (projects, chosen, rule, totals)
 *   period:   the saved claim period { start, end }
 *   sources:  from buildSources
 *
 * Returns { title, period, rule, chosen, projects: [{ epicKey, summary,
 * figures, answers: [{ heading, paragraphs }], footnotes }], review, counts },
 * where review lists what the warning panel asks a person to check.
 */
export function buildDraft({ projects, costs, period, sources }) {
  const review = { uncited: [], gaps: [], notFound: [], otherProjects: [] };
  const counts = { sentences: 0, cited: 0, footnotes: 0 };
  const figuresOf = new Map(costs.projects.map((project) => [project.key, project]));

  const drafted = projects.map(({ epicKey, answers }) => {
    const footnotes = []; // sources in the order this project first cites them
    const numberOf = (source) => {
      let index = footnotes.indexOf(source);
      if (index === -1) index = footnotes.push(source) - 1;
      return index + 1;
    };
    const figures = figuresOf.get(epicKey);
    const where = (heading) => `${epicKey}, heading ${ANSWER_HEADINGS.indexOf(heading) + 1} (${heading.short})`;

    const answerParts = ANSWER_HEADINGS.map((heading) => {
      const paragraphs = answers[heading.id]
        .split(/\n+/)
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => {
          // "Not enough evidence." and the sentences explaining what is
          // missing make one item in the panel, not a list of uncited sentences.
          let gapNote = null;
          const sentences = splitSentences(line).map((sentence) => {
            const text = sentenceText(sentence);
            const parts = sentence.parts.map((part) => {
              if (part.text !== undefined) return part;
              const { refs, unknown } = readCitation(part.cite, sources);
              for (const missing of unknown) review.notFound.push(`${where(heading)}: "${missing}" is not a work item or linked Confluence page in this space.`);
              for (const ref of refs) {
                if (!ref.epicKeys.includes(epicKey)) {
                  review.otherProjects.push(`${where(heading)}: ${ref.kind === 'issue' ? ref.id : `"${ref.label}"`} belongs to ${listWords(ref.epicKeys) || 'no project'}, not ${epicKey}.`);
                }
              }
              return { refs: refs.map((ref) => ({ ...ref, number: numberOf(ref) })), unknown };
            });
            const cited = parts.some((part) => part.refs?.length);
            const gap = isEvidenceGap(text);
            if (text) {
              counts.sentences += 1;
              if (cited) counts.cited += 1;
              if (gap) gapNote = [text];
              else if (!cited && gapNote) gapNote.push(text);
              else if (!cited) review.uncited.push(`${where(heading)}: "${quote(text)}"`);
            }
            return { parts, cited, gap, text };
          });
          if (gapNote) review.gaps.push(`${where(heading)}: ${quote(gapNote.join(' '))}`);
          return sentences;
        });
      return { heading, paragraphs };
    });
    counts.footnotes += footnotes.length;
    return {
      epicKey,
      summary: figures?.summary ?? '',
      epicUrl: sources.issues.get(epicKey)?.url ?? '',
      figures,
      answers: answerParts,
      footnotes,
    };
  });

  return {
    title: draftTitle(period),
    period,
    rule: costs.rule,
    chosen: costs.chosen,
    projects: drafted,
    review,
    counts,
  };
}

/* ------------------------------------------------------------------ */
/* Confluence storage format                                           */
/* ------------------------------------------------------------------ */

/** Escapes text for XHTML: &, <, > and quotes. */
export function escapeXml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** A link, or plain text when there is no address. */
function link(url, text) {
  return url ? `<a href="${escapeXml(url)}">${escapeXml(text)}</a>` : escapeXml(text);
}

/** One sentence with its footnote numbers as superscript links. */
function renderSentence(sentence) {
  let html = '';
  for (const part of sentence.parts) {
    if (part.text !== undefined) {
      html += escapeXml(part.text);
      continue;
    }
    html = html.replace(/\s+$/, '');
    for (const ref of part.refs) html += `<sup>${link(ref.url, `[${ref.number}]`)}</sup>`;
    if (part.unknown.length) html += `<sup>[not found: ${escapeXml(part.unknown.join('; '))}]</sup>`;
  }
  return html.trim();
}

/** A bulleted list with a bold lead-in, or nothing when the list is empty. */
function reviewList(title, items) {
  if (!items.length) return '';
  const shown = items.slice(0, FORM_LIMITS.maxListed);
  const more = items.length - shown.length;
  return (
    `<p><strong>${escapeXml(`${title} (${items.length})`)}</strong></p>` +
    `<ul>${shown.map((item) => `<li>${escapeXml(item)}</li>`).join('')}${more ? `<li>${escapeXml(`and ${more} more`)}</li>` : ''}</ul>`
  );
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
  return [
    `Staff costs in the claim period: ${range(figures.costLowPence, figures.costHighPence, formatPounds)}, from ` +
      `${range(figures.hoursLow, figures.hoursHigh, formatHours)} logged on work items labelled direct or indirect, at the hourly ` +
      'rates saved on the Settings tab of the R&D claim page. The low figure counts only labels given with high confidence.',
    `${STAFF_COSTS_ONLY} The type of relief and the amount to claim are for the company and its adviser to decide.`,
  ];
}

/**
 * The whole page in Confluence storage format (XHTML): the warning panel,
 * a short introduction, then for each project the six headings and its
 * numbered sources.
 */
export function renderDraft(draft, { today = new Date() } = {}) {
  const { review, counts } = draft;
  const madeOn = longDay(today.toISOString().slice(0, 10));
  const allCited =
    !review.uncited.length && !review.gaps.length && !review.notFound.length
      ? `<p>${escapeXml(`All ${counts.sentences} sentences cite their sources. Check that each source says what its sentence says.`)}</p>`
      : '';
  const panel =
    '<ac:structured-macro ac:name="warning" ac:schema-version="1"><ac:rich-text-body>' +
    `<p><strong>${escapeXml(DRAFT_WARNING)}</strong></p>` +
    reviewList('Sentences without a source', review.uncited) +
    reviewList('Not enough evidence', review.gaps) +
    reviewList('Sources that were not found', review.notFound) +
    reviewList('Sources from another project', review.otherProjects) +
    allCited +
    '</ac:rich-text-body></ac:structured-macro>';

  const keys = draft.projects.map((project) => project.epicKey);
  const share =
    draft.chosen?.shareHigh !== undefined ? ` Together they account for ${formatPercent(draft.chosen.shareHigh)} of the staff costs on the high figure.` : '';
  const intro =
    `<p>${escapeXml(
      `Claim period: ${longDay(draft.period.start)} to ${longDay(draft.period.end)}. This draft lays the team's own evidence out ` +
        "under the headings HMRC's guidance gives for the Additional Information Form, for the team and its adviser to edit. It covers " +
        `${listWords(keys)}, the projects the cost rules on the R&D claim page chose from the ones the team approved.${share} ` +
        `${draft.rule?.text ?? ''}`
    ).trim()} ${link(AIF_GUIDANCE_URL, "HMRC's guidance on the Additional Information Form")}</p>` +
    `<p>${escapeXml('Each number in square brackets links to the work item or Confluence page its sentence relies on.')}</p>`;

  const sections = draft.projects.map((project) => {
    const headings = project.answers.map(({ heading, paragraphs }, index) => {
      const body = paragraphs.map((sentences) => `<p>${sentences.map(renderSentence).filter(Boolean).join(' ')}</p>`).join('');
      const extra = heading.id === 'how' ? `<p><em>${escapeXml(indirectLine(project.figures))}</em></p>` : '';
      return `<h3>${escapeXml(`${index + 1}. ${heading.title}`)}</h3>${body}${extra}`;
    });
    const relief = `<h3>${escapeXml(`6. ${RELIEF_HEADING}`)}</h3>${reliefLines(project.figures).map((line) => `<p>${escapeXml(line)}</p>`).join('')}`;
    const footnotes = project.footnotes.length
      ? `<h4>${escapeXml(`Sources for ${project.epicKey}`)}</h4><ol>${project.footnotes
          .map((source) => `<li>${link(source.url, source.kind === 'page' ? `${source.label} (Confluence page)` : source.label)}</li>`)
          .join('')}</ol>`
      : `<h4>${escapeXml(`Sources for ${project.epicKey}`)}</h4><p>${escapeXml('No sources are cited.')}</p>`;
    return `<h2>${link(project.epicUrl, `${project.epicKey}: ${project.summary}`)}</h2>${headings.join('')}${relief}${footnotes}`;
  });

  const footer = `<p><em>${escapeXml(
    `Made by R&D Claim Agent on ${madeOn} from the team's records in Jira and Confluence. ` +
      'The team and its adviser decide. A qualified person must review this before anything is filed.'
  )}</em></p>`;

  return `${panel}${intro}${sections.join('')}${footer}`;
}

/**
 * draft-form's answer to the agent: where the page is, what each project
 * holds, and what the warning panel asks a person to check.
 */
export function draftForAgent({ draft, page, spaceKey }) {
  const cap = (items) => (items.length > 10 ? [...items.slice(0, 10), `and ${items.length - 10} more`] : items);
  return {
    page: { title: page.title, url: page.url, action: page.action, version: page.version },
    confluenceSpace: spaceKey,
    projects: draft.projects.map((project) => {
      const sentences = project.answers.flatMap((answer) => answer.paragraphs.flat()).filter((sentence) => sentence.text);
      return {
        epicKey: project.epicKey,
        summary: project.summary,
        sentences: sentences.length,
        sentencesWithSources: sentences.filter((sentence) => sentence.cited).length,
        footnotes: project.footnotes.length,
      };
    }),
    forReview: {
      sentencesWithoutSource: cap(draft.review.uncited),
      notEnoughEvidence: cap(draft.review.gaps),
      sourcesNotFound: cap(draft.review.notFound),
      sourcesFromAnotherProject: cap(draft.review.otherProjects),
    },
    tellTheUser:
      'Give the user the page link and list everything under forReview, which the warning panel at the top of the page also lists. ' +
      'The team and its adviser edit the draft and decide. A qualified person must review it before anything is filed.',
  };
}
