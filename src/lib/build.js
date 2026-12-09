/**
 * Builds what the two read actions send back to the agent, from data already
 * fetched from Jira and Confluence. Pure functions with no Forge imports, so
 * the unit tests can feed them sample API responses.
 *
 * The shapes follow the Jira REST API v3: an issue is { key, fields: { ... } },
 * fields.worklog is { worklogs: [...] }, fields.comment is { comments: [...] }.
 */
import { hoursInPeriod, roundHours } from './period.js';
import { adfToText, storageToText, trimText } from './text.js';
import { confluencePagesFromRemoteLinks } from './links.js';

/** Largest response get-project-evidence sends, in bytes of JSON. */
export const MAX_EVIDENCE_BYTES = 100_000;

/**
 * Text limits, in characters, tried in order until the evidence fits in
 * MAX_EVIDENCE_BYTES. The first row is the normal one: comments up to 1,000
 * characters and Confluence pages up to 6,000.
 */
export const EVIDENCE_LIMITS = [
  { description: 4000, comment: 1000, page: 6000 },
  { description: 2000, comment: 600, page: 4000 },
  { description: 1000, comment: 300, page: 2500 },
  { description: 500, comment: 200, page: 1500 },
];

/* ------------------------------------------------------------------ */
/* list-claim-projects                                                 */
/* ------------------------------------------------------------------ */

/**
 * One line per epic: key, summary, status, number of child work items, hours
 * logged inside the period (on the epic and its children) and linked
 * Confluence pages.
 *
 *   epics:             issues with fields summary, status and worklog
 *   children:          issues with fields parent and worklog
 *   remoteLinksByEpic: { [epicKey]: remote links from Jira }
 *   period:            { start, end } as YYYY-MM-DD
 */
export function buildProjectList({ epics = [], children = [], remoteLinksByEpic = {}, period }) {
  const childrenByEpic = new Map();
  for (const child of children) {
    const parentKey = child?.fields?.parent?.key;
    if (!parentKey) continue;
    if (!childrenByEpic.has(parentKey)) childrenByEpic.set(parentKey, []);
    childrenByEpic.get(parentKey).push(child);
  }

  return epics.map((epic) => {
    const kids = childrenByEpic.get(epic.key) ?? [];
    const worklogs = [epic, ...kids].flatMap(worklogsOf);
    return {
      key: epic.key,
      summary: epic.fields?.summary ?? '',
      status: epic.fields?.status?.name ?? 'Unknown',
      childWorkItems: kids.length,
      hoursInPeriod: hoursInPeriod(worklogs, period.start, period.end),
      confluencePages: confluencePagesFromRemoteLinks(remoteLinksByEpic[epic.key]).map(({ title, url }) => ({ title, url })),
    };
  });
}

/* ------------------------------------------------------------------ */
/* get-project-evidence                                                */
/* ------------------------------------------------------------------ */

/**
 * The evidence for one epic, with text trimmed to the given limits.
 *
 *   epic:     the epic issue (fields summary, issuetype, status, labels, description, worklog)
 *   children: its child issues (same fields plus comment)
 *   pages:    [{ title, url, storage }] for each linked Confluence page,
 *             or [{ title, url, error }] when a page couldn't be read
 *   period:   { start, end } as YYYY-MM-DD, or both null for all dates
 *   limits:   one row of EVIDENCE_LIMITS
 */
export function buildEvidence({ epic, children = [], pages = [], period, limits = EVIDENCE_LIMITS[0] }) {
  const start = period?.start ?? null;
  const end = period?.end ?? null;
  const notes = [];
  let cutCount = 0;
  const cut = (text, max) => {
    const result = trimText(text, max);
    if (result.cut) cutCount += 1;
    return result.text;
  };

  const commentList = (issue) =>
    commentsOf(issue).map((comment) => ({
      author: comment.author?.displayName ?? 'Unknown',
      date: String(comment.created ?? '').slice(0, 10),
      text: cut(adfToText(comment.body), limits.comment),
    }));

  const workItems = children.map((issue) => ({
    key: issue.key,
    type: issue.fields?.issuetype?.name ?? '',
    summary: issue.fields?.summary ?? '',
    status: issue.fields?.status?.name ?? '',
    labels: issue.fields?.labels ?? [],
    description: cut(adfToText(issue.fields?.description), limits.description),
    comments: commentList(issue),
    hours: hoursInPeriod(worklogsOf(issue), start, end),
  }));

  const confluencePages = pages.map((page) =>
    page.error
      ? { title: page.title, url: page.url, error: page.error }
      : { title: page.title, url: page.url, text: cut(storageToText(page.storage), limits.page) }
  );

  const epicHours = hoursInPeriod(worklogsOf(epic), start, end);
  const totalHours = roundHours(epicHours + workItems.reduce((sum, item) => sum + item.hours, 0));

  if (!pages.length) notes.push(`No Confluence page is linked to ${epic.key}.`);
  if (!children.length) notes.push(`${epic.key} has no child work items.`);
  if (cutCount) notes.push(`${cutCount} long texts were shortened; each ends with "…".`);

  return {
    epic: {
      key: epic.key,
      type: epic.fields?.issuetype?.name ?? '',
      summary: epic.fields?.summary ?? '',
      status: epic.fields?.status?.name ?? '',
      labels: epic.fields?.labels ?? [],
      description: cut(adfToText(epic.fields?.description), limits.description),
      comments: commentList(epic),
      hoursOnEpicItself: epicHours,
    },
    hoursCover: start ? `worklogs starting from ${start} to ${end}, both days included` : 'all worklogs, because no period was given',
    totalHours,
    workItems,
    confluencePages,
    notes,
  };
}

/**
 * Builds the evidence with the normal limits, then with tighter ones until the
 * JSON fits in maxBytes. If even the tightest limits are too big, it drops the
 * last work items' comments and then the last work items, and says so.
 */
export function buildEvidenceThatFits(input, maxBytes = MAX_EVIDENCE_BYTES) {
  let evidence;
  for (const limits of EVIDENCE_LIMITS) {
    evidence = buildEvidence({ ...input, limits });
    if (jsonBytes(evidence) <= maxBytes) return evidence;
  }

  // Still too big: leave out comments from the last work item backwards, then
  // the epic's own comments, then whole work items from the end, then pages.
  // The notes saying what was left out are counted in the size as we go.
  const baseNotes = [...evidence.notes];
  const allItems = evidence.workItems.length;
  const allPages = evidence.confluencePages.length;
  let droppedComments = 0;
  const tooBig = () => {
    evidence.notes = [...baseNotes];
    if (droppedComments) evidence.notes.push(`${droppedComments} comments were left out to keep the answer small.`);
    if (evidence.workItems.length < allItems) {
      evidence.notes.push(
        `Only the first ${evidence.workItems.length} of ${allItems} work items are shown, to keep the answer small. totalHours still counts all of them.`
      );
    }
    if (evidence.confluencePages.length < allPages) {
      evidence.notes.push(`Only ${evidence.confluencePages.length} of ${allPages} linked Confluence pages are shown, to keep the answer small.`);
    }
    return jsonBytes(evidence) > maxBytes;
  };

  for (let i = evidence.workItems.length - 1; i >= 0 && tooBig(); i -= 1) {
    droppedComments += evidence.workItems[i].comments.length;
    evidence.workItems[i].comments = [];
  }
  if (tooBig()) {
    droppedComments += evidence.epic.comments.length;
    evidence.epic.comments = [];
  }
  while (evidence.workItems.length && tooBig()) evidence.workItems.pop();
  while (evidence.confluencePages.length && tooBig()) evidence.confluencePages.pop();
  tooBig(); // Brings the notes up to date with the final state.
  return evidence;
}

/** Size of a value as JSON, in bytes (UTF-8). */
export function jsonBytes(value) {
  return Buffer.byteLength(JSON.stringify(value), 'utf8');
}

/* ------------------------------------------------------------------ */
/* Shared helpers                                                      */
/* ------------------------------------------------------------------ */

/** The worklogs held on an issue from Jira's API. */
export function worklogsOf(issue) {
  return issue?.fields?.worklog?.worklogs ?? [];
}

/** The comments held on an issue from Jira's API. */
export function commentsOf(issue) {
  return issue?.fields?.comment?.comments ?? [];
}

/**
 * True when Jira returned only some of an issue's worklogs or comments.
 * Search results hold at most 20 worklogs per issue, for example.
 */
export function isPartial(list) {
  const shown = list?.worklogs?.length ?? list?.comments?.length ?? 0;
  return typeof list?.total === 'number' && list.total > shown;
}

/**
 * Runs fn on every item, at most `limit` at a time, and returns the results in
 * the same order. Used to fetch several work items' details in parallel
 * without flooding the API.
 */
export async function mapWithLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await fn(items[index], index);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}
