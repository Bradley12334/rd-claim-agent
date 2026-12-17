/**
 * Rule-based checks: simple text and hours checks on one epic's records, for
 * the Projects tab. They need no Rovo, so the page is useful on a site
 * without it. They look for set phrases and count hours; they don't judge
 * the work, and they are separate from the agent's assessment.
 *
 * Pure functions with no Forge imports, so the unit tests can run them with
 * plain Node (npm test). The evidence comes in the shapes the Jira and
 * Confluence REST APIs return, gathered the same way as get-project-evidence.
 *
 *   1. Confluence page linked: at least one page is linked to the epic.
 *   2. Uncertainty named: the records use one of UNCERTAINTY_PHRASES.
 *   3. Failed approach recorded: the records use one of FAILED_APPROACH_PHRASES.
 *   4. Hours inside the period: warns with the hours logged before and after it.
 *   5. rnd labels backed up: warns when a work item is labelled rnd but
 *      checks 2 and 3 both found nothing.
 *
 * Matching ignores case, treats curly and straight apostrophes the same, and
 * needs each phrase to start at the start of a word ("parked" never matches
 * inside "sparked"). Each check says which phrase matched and where.
 */
import { adfToText, storageToText } from './lib/text.js';
import { worklogDate } from './lib/period.js';

export const UNCERTAINTY_PHRASES = [
  'what we did not know',
  "what we don't know",
  'we did not know',
  "we don't know",
  'we do not know',
  'we do not yet know',
  'unknown whether',
  'not known whether',
  'uncertain',
  'hypothesis',
  'still open',
];

export const FAILED_APPROACH_PHRASES = [
  "didn't work",
  'did not work',
  "doesn't work",
  "won't reach",
  "won't get near",
  "didn't reach",
  'did not reach',
  'below target',
  'too slow',
  'too noisy',
  'unusable',
  'made things worse',
  'not enough',
  'abandoned',
  'gave up',
  'parked',
];

/** Jira labels that mean "this is R&D" to a team. */
export const RND_LABELS = ['rnd', 'r&d'];

/** The checks, in the order the page shows them. */
export const CHECKS = [
  { id: 'page', name: 'Confluence page linked' },
  { id: 'uncertainty', name: 'Uncertainty named' },
  { id: 'failedApproach', name: 'Failed approach recorded' },
  { id: 'hours', name: 'Hours inside the period' },
  { id: 'rndLabels', name: 'rnd labels backed up' },
];

/* ------------------------------------------------------------------ */
/* Finding phrases                                                     */
/* ------------------------------------------------------------------ */

/** Lower case, straight apostrophes and quotes, single spaces. */
export function normaliseForMatch(text) {
  return String(text ?? '')
    .replace(/\s+/g, ' ')
    .toLowerCase()
    .replace(/[‘’‚‛′`´]/g, "'")
    .replace(/[“”„‟″]/g, '"');
}

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The phrase from the list that appears first in the text, as
 * { phrase, excerpt } or null. A phrase must start at the start of a word.
 * excerpt is up to 60 characters either side of the match, for context.
 */
export function findPhrase(text, phrases) {
  const flat = String(text ?? '').replace(/\s+/g, ' ');
  const normal = normaliseForMatch(flat);
  let best = null;
  for (const phrase of phrases) {
    const match = new RegExp(`(^|[^a-z0-9])${escapeRegExp(normaliseForMatch(phrase))}`).exec(normal);
    if (!match) continue;
    const index = match.index + match[1].length;
    if (!best || index < best.index) best = { phrase, index };
  }
  if (!best) return null;
  // Lower-casing can change the length of a few non-English letters; if it
  // did, take the excerpt from the normalised text instead.
  const source = normal.length === flat.length ? flat : normal;
  const from = Math.max(0, best.index - 60);
  const to = Math.min(source.length, best.index + best.phrase.length + 60);
  const excerpt = `${from > 0 ? '…' : ''}${source.slice(from, to).trim()}${to < source.length ? '…' : ''}`;
  return { phrase: best.phrase, excerpt };
}

/**
 * Every piece of text in one epic's records, in the order they are searched:
 * the epic (summary, description, comments), each work item (the same), then
 * each linked Confluence page. Each entry is { text, where }, where `where`
 * says in words where the text is, such as "a comment on FL-3".
 */
export function textsOf({ epic, children = [], pages = [] }) {
  const texts = [];
  const fromIssue = (issue) => {
    if (!issue?.key) return;
    const fields = issue.fields ?? {};
    texts.push({ text: fields.summary ?? '', where: `the summary of ${issue.key}` });
    texts.push({ text: adfToText(fields.description), where: `the description of ${issue.key}` });
    for (const comment of fields.comment?.comments ?? []) {
      texts.push({ text: adfToText(comment.body), where: `a comment on ${issue.key}` });
    }
  };
  fromIssue(epic);
  children.forEach(fromIssue);
  for (const page of pages) {
    if (page?.storage) texts.push({ text: storageToText(page.storage), where: `the Confluence page "${page.title}"` });
  }
  return texts.filter((entry) => entry.text);
}

/** The first of the phrases found anywhere in the texts, as { phrase, where, excerpt } or null. */
export function findInTexts(texts, phrases) {
  for (const entry of texts) {
    const found = findPhrase(entry.text, phrases);
    if (found) return { ...found, where: entry.where };
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* Hours outside the period                                            */
/* ------------------------------------------------------------------ */

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** "4 November 2024" for "2024-11-04". */
export function longDay(day) {
  const [year, month, date] = String(day).split('-').map(Number);
  return `${date} ${MONTHS[month - 1]} ${year}`;
}

/** "4 to 14 November 2024", "28 October to 3 November 2024" or "4 November 2024". */
export function dayRange(first, last) {
  if (first === last) return longDay(first);
  const [yearA, monthA, dayA] = first.split('-').map(Number);
  const [yearB, monthB] = last.split('-').map(Number);
  if (yearA === yearB && monthA === monthB) return `${dayA} to ${longDay(last)}`;
  if (yearA === yearB) return `${dayA} ${MONTHS[monthA - 1]} to ${longDay(last)}`;
  return `${longDay(first)} to ${longDay(last)}`;
}

/** Hours to two decimal places, as text: "8 h", "0.5 h". */
const hoursText = (hours) => `${Math.round(hours * 100) / 100} h`;

/**
 * Hours on the epic and its work items logged before, inside and after the
 * period, with the first and last day of each part outside it.
 */
export function hoursAroundPeriod(issues, period) {
  const parts = {
    before: { seconds: 0, first: null, last: null },
    inside: { seconds: 0 },
    after: { seconds: 0, first: null, last: null },
  };
  for (const issue of issues) {
    for (const worklog of issue?.fields?.worklog?.worklogs ?? []) {
      const day = worklogDate(worklog);
      if (!day) continue;
      const seconds = Number(worklog.timeSpentSeconds) || 0;
      const part = period?.start && day < period.start ? parts.before : period?.end && day > period.end ? parts.after : parts.inside;
      part.seconds += seconds;
      if (part !== parts.inside) {
        if (!part.first || day < part.first) part.first = day;
        if (!part.last || day > part.last) part.last = day;
      }
    }
  }
  const hours = (part) => Math.round((part.seconds / 3600) * 100) / 100;
  return {
    before: { hours: hours(parts.before), first: parts.before.first, last: parts.before.last },
    inside: { hours: hours(parts.inside) },
    after: { hours: hours(parts.after), first: parts.after.first, last: parts.after.last },
  };
}

/* ------------------------------------------------------------------ */
/* The five checks                                                     */
/* ------------------------------------------------------------------ */

/**
 * Runs the five checks on one epic's records.
 *
 *   epic:     the epic issue (fields summary, description, comment, labels, worklog)
 *   children: its work items (the same fields)
 *   pages:    the Confluence pages linked to the epic: [{ title, url, storage }],
 *             or [{ title, url, error }] for a page that couldn't be read
 *   period:   the claim period, { start, end } as YYYY-MM-DD
 *
 * Returns { epicKey, checks, warnings }, where checks is one entry per CHECKS
 * item: { id, name, passed, reason } plus phrase, where and excerpt for the
 * phrase checks, and warnings counts the checks that didn't pass.
 */
export function runChecks({ epic, children = [], pages = [], period }) {
  const results = [];
  const texts = textsOf({ epic, children, pages });

  // 1. Confluence page linked.
  const unreadable = pages.filter((page) => page?.error);
  results.push({
    id: 'page',
    passed: pages.length > 0,
    reason: pages.length
      ? `${pages.length === 1 ? '1 page' : `${pages.length} pages`} linked: ${pages.map((page) => page.title).join('; ')}.` +
        (unreadable.length
          ? ` The checks couldn't read ${unreadable.map((page) => page.title).join('; ')}: check that ` +
            `${unreadable.length === 1 ? 'it still exists and you can open it' : 'they still exist and you can open them'}, ` +
            'or remove the link from the epic.'
          : '')
      : 'No Confluence page is linked to the epic.',
  });

  // 2 and 3. Phrases.
  const uncertainty = findInTexts(texts, UNCERTAINTY_PHRASES);
  results.push(
    uncertainty
      ? { id: 'uncertainty', passed: true, reason: `Found "${uncertainty.phrase}" in ${uncertainty.where}.`, ...uncertainty }
      : {
          id: 'uncertainty',
          passed: false,
          reason: 'No phrase naming an uncertainty, such as "we don\'t know" or "hypothesis", in the epic, its work items, their comments or linked pages.',
        }
  );
  const failed = findInTexts(texts, FAILED_APPROACH_PHRASES);
  results.push(
    failed
      ? { id: 'failedApproach', passed: true, reason: `Found "${failed.phrase}" in ${failed.where}.`, ...failed }
      : {
          id: 'failedApproach',
          passed: false,
          reason: 'No phrase recording a failed approach, such as "didn\'t work" or "too slow", in the epic, its work items, their comments or linked pages.',
        }
  );

  // 4. Hours outside the claim period.
  const hours = hoursAroundPeriod([epic, ...children], period);
  const outside = [];
  if (hours.before.hours > 0) {
    outside.push(`${hoursText(hours.before.hours)} before it (${dayRange(hours.before.first, hours.before.last)})`);
  }
  if (hours.after.hours > 0) {
    outside.push(`${hoursText(hours.after.hours)} after it (${dayRange(hours.after.first, hours.after.last)})`);
  }
  results.push({
    id: 'hours',
    passed: outside.length === 0,
    reason: outside.length
      ? `Logged outside the claim period: ${outside.join(' and ')}. Only hours inside the period count.`
      : hours.inside.hours > 0
        ? `All ${hoursText(hours.inside.hours)} were logged inside the claim period.`
        : 'No hours are logged.',
    before: hours.before,
    after: hours.after,
  });

  // 5. rnd labels without evidence.
  const labelled = [epic, ...children].filter((issue) =>
    (issue?.fields?.labels ?? []).some((label) => RND_LABELS.includes(String(label).toLowerCase()))
  );
  const keys = labelled.map((issue) => issue.key);
  const listed = keys.length > 4 ? `${keys.slice(0, 4).join(', ')} and ${keys.length - 4} more` : keys.join(', ');
  const noEvidence = !uncertainty && !failed;
  results.push({
    id: 'rndLabels',
    passed: !keys.length || !noEvidence,
    reason: !keys.length
      ? 'No work item is labelled rnd.'
      : noEvidence
        ? `${listed} ${keys.length === 1 ? 'is' : 'are'} labelled rnd, but the records name no uncertainty and no failed approach.`
        : `${listed} ${keys.length === 1 ? 'is' : 'are'} labelled rnd, and the records name an uncertainty or a failed approach.`,
    keys,
  });

  const names = Object.fromEntries(CHECKS.map((check) => [check.id, check.name]));
  const checks = results.map((result) => ({ name: names[result.id], ...result }));
  return { epicKey: epic?.key ?? null, checks, warnings: checks.filter((check) => !check.passed).length };
}
