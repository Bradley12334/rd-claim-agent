/**
 * Reading a Jira space's projects and what was saved about them. Shared by the
 * Rovo actions and the R&D claim page, so both show the same numbers.
 *
 * Jira and Confluence are always read as the user (see lib/atlassian.js), and
 * stored assessments are only returned for epics the user can see in Jira.
 */
import { buildProjectList, mapWithLimit } from './lib/build.js';
import { completeIssue, getConfluencePage, getDisplayName, getRemoteLinks, searchIssues } from './lib/atlassian.js';
import { byEpicKey } from './lib/assessments.js';
import { confluencePagesFromRemoteLinks } from './lib/links.js';
import { describeError, isConsentError } from './lib/errors.js';
import { pageReadError } from './lib/messages.js';
import { effectiveSettings, ratesByPerson } from './lib/settings.js';
import { getSettings, listStoredForProject } from './lib/store.js';
import { calculateCosts, costInputsFromJira } from './costs.js';
import { runChecks } from './checks.js';

/** How many Jira or Confluence calls to run at the same time. */
export const PARALLEL_CALLS = 5;

/** The fields read for each epic and for its child work items. */
const EPIC_FIELDS = ['summary', 'status', 'worklog'];
const CHILD_FIELDS = ['parent', 'summary', 'issuetype', 'status', 'worklog'];
/** The extra fields the rule-based checks search. */
const TEXT_FIELDS = ['description', 'comment', 'labels'];

/** At most this many names are looked up for one answer. */
const MAX_NAMES = 50;

/**
 * Current names for account IDs, as { [accountId]: displayName }, looked up
 * as the user. Saved records keep only account IDs, so this is how answers and
 * the form draft name people. A name that can't be read is left out, so the
 * caller falls back to another word; only missing consent is passed on.
 */
export async function liveNames(accountIds = []) {
  const unique = [...new Set(accountIds.filter((id) => typeof id === 'string' && id))].slice(0, MAX_NAMES);
  const names = {};
  await mapWithLimit(unique, PARALLEL_CALLS, async (accountId) => {
    try {
      const name = await getDisplayName(accountId);
      if (name) names[accountId] = name;
    } catch (err) {
      if (isConsentError(err)) throw err;
      // No account ID in the log: it would tie a person to the error.
      console.warn('Could not read a name from Jira:', err?.message ?? err);
    }
  });
  return names;
}

/** The epics in a Jira space that the user can see, in key order. */
export function findEpics(projectKey, fields) {
  return searchIssues(`project = "${projectKey}" AND issuetype = Epic ORDER BY key ASC`, fields);
}

/** Groups child work items by the key of their parent epic: Map(epicKey -> [issues]). */
export function childrenByEpic(children = []) {
  const groups = new Map();
  for (const child of children) {
    const parentKey = child?.fields?.parent?.key;
    if (!parentKey) continue;
    if (!groups.has(parentKey)) groups.set(parentKey, []);
    groups.get(parentKey).push(child);
  }
  return groups;
}

/**
 * The epics in a Jira space as projects (see buildProjectList): key, summary,
 * status, number of work items, hours inside the period and linked
 * Confluence pages. Also returns the epics, their child work items and each
 * epic's remote links as Jira sent them.
 *
 * With withText, the epics and work items also carry description, comments
 * and labels, for the rule-based checks.
 */
export async function loadClaimProjects(projectKey, period, { withText = false } = {}) {
  const extra = withText ? TEXT_FIELDS : [];
  const epics = await findEpics(projectKey, [...EPIC_FIELDS, ...extra]);
  if (!epics.length) return { epics, children: [], projects: [], remoteLinksByEpic: {} };

  // Child work items, 50 epics per search to keep the JQL short.
  const children = [];
  for (let i = 0; i < epics.length; i += 50) {
    const keys = epics.slice(i, i + 50).map((epic) => epic.key);
    children.push(...(await searchIssues(`parent in (${keys.join(', ')}) ORDER BY key ASC`, [...CHILD_FIELDS, ...extra])));
  }

  // All worklogs and comments (search results hold at most 20 per item), and each epic's links.
  await mapWithLimit([...epics, ...children], PARALLEL_CALLS, completeIssue);
  const links = await mapWithLimit(epics, PARALLEL_CALLS, (epic) => getRemoteLinks(epic.key));
  const remoteLinksByEpic = Object.fromEntries(epics.map((epic, i) => [epic.key, links[i]]));

  return { epics, children, remoteLinksByEpic, projects: buildProjectList({ epics, children, remoteLinksByEpic, period }) };
}

/**
 * Reads one linked Confluence page as the user: { title, url, storage }. A
 * page that can't be read comes back as { title, url, error } instead of
 * stopping everything, except for missing consent, which must reach Forge.
 */
export async function readLinkedPage(link) {
  try {
    const page = await getConfluencePage(link.pageId);
    return { title: page.title || link.title, url: link.url, storage: page.storage };
  } catch (err) {
    if (isConsentError(err)) throw err;
    console.warn(`Could not read Confluence page ${link.pageId}:`, err?.message ?? err);
    return { title: link.title, url: link.url, error: pageReadError({ status: err?.status, sentence: describeError(err) }) };
  }
}

/**
 * The Confluence pages linked to each epic, with their text:
 * { [epicKey]: [{ title, url, storage } or { title, url, error }] }.
 * A page linked to several epics is read once.
 */
export async function loadLinkedPages(epics, remoteLinksByEpic) {
  const linksByEpic = epics.map((epic) => confluencePagesFromRemoteLinks(remoteLinksByEpic[epic.key]));
  const unique = new Map();
  for (const link of linksByEpic.flat()) if (!unique.has(link.pageId)) unique.set(link.pageId, link);
  const read = await mapWithLimit([...unique.values()], PARALLEL_CALLS, readLinkedPage);
  const byId = new Map([...unique.keys()].map((pageId, i) => [pageId, read[i]]));
  return Object.fromEntries(epics.map((epic, i) => [epic.key, linksByEpic[i].map((link) => ({ ...byId.get(link.pageId), url: link.url }))]));
}

/**
 * The rule-based checks for every epic: { [epicKey]: runChecks result }.
 * epics and children must have been loaded with withText.
 */
export function checksForEpics({ epics, children, pagesByEpic, period }) {
  const groups = childrenByEpic(children);
  return Object.fromEntries(
    epics.map((epic) => [epic.key, runChecks({ epic, children: groups.get(epic.key) ?? [], pages: pagesByEpic[epic.key] ?? [], period })])
  );
}

/**
 * The saved assessments and decisions for a Jira space, as
 * { records: { [epicKey]: assessment }, decisions: { [epicKey]: decision }, hiddenCount },
 * keeping only epics in visibleEpicKeys. hiddenCount says how many saved
 * assessments were left out because their epic is gone or hidden from the user.
 */
export async function loadSavedForEpics(projectKey, visibleEpicKeys) {
  const { assessments, decisions } = await listStoredForProject(projectKey);
  const visible = new Set(visibleEpicKeys);
  return {
    records: byEpicKey(assessments.filter((record) => visible.has(record?.epicKey))),
    decisions: byEpicKey(decisions.filter((record) => visible.has(record?.epicKey))),
    hiddenCount: assessments.filter((record) => !visible.has(record?.epicKey)).length,
  };
}

/** The settings for a Jira space with defaults filled in (see effectiveSettings), and the record as saved. */
export async function loadSettings(projectKey) {
  const saved = await getSettings(projectKey);
  return { saved, settings: effectiveSettings(saved, { projectKey }) };
}

/**
 * The cost rules run on a Jira space: the saved assessments and decisions,
 * the hours in the saved claim period and the saved rates. Shared by the
 * Costs tab and its Create form draft button. With withText, the epics and
 * work items also carry description, comments and labels, for the draft.
 *
 * Returns { ok: true, settings, period, result, epics, children,
 * remoteLinksByEpic, records, decisions } with result from calculateCosts, or
 * { ok: false, needsSettings: true, error } when the claim period or the
 * default rate hasn't been saved yet.
 */
export async function loadCosts(projectKey, { withText = false } = {}) {
  const { settings } = await loadSettings(projectKey);
  if (settings.periodSource !== 'saved' || settings.defaultRate === null) {
    return {
      ok: false,
      needsSettings: true,
      settings,
      error:
        `No claim period and default hourly rate are saved for Jira space ${projectKey} yet. ` +
        'Save them on the Settings tab of the R&D claim page in that space.',
    };
  }
  const period = settings.period;
  const { epics, children, remoteLinksByEpic } = await loadClaimProjects(projectKey, period, { withText });
  const { records, decisions } = await loadSavedForEpics(
    projectKey,
    epics.map((epic) => epic.key)
  );
  const result = calculateCosts({
    projects: costInputsFromJira({ epics, children, records, decisions, period }),
    defaultRate: settings.defaultRate,
    rates: ratesByPerson(settings.rates),
  });
  return { ok: true, settings, period, result, epics, children, remoteLinksByEpic, records, decisions };
}
