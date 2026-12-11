/**
 * Reading a Jira space's projects and what was saved about them. Shared by the
 * Rovo actions and the R&D claim page, so both show the same numbers.
 *
 * Jira is always read as the user (see lib/atlassian.js), and stored
 * assessments are only returned for epics the user can see in Jira.
 */
import { buildProjectList, mapWithLimit } from './lib/build.js';
import { completeIssue, getRemoteLinks, searchIssues } from './lib/atlassian.js';
import { byEpicKey } from './lib/assessments.js';
import { listStoredForProject } from './lib/store.js';

/** How many Jira or Confluence calls to run at the same time. */
export const PARALLEL_CALLS = 5;

/** The fields read for each epic's child work items. */
const CHILD_FIELDS = ['parent', 'summary', 'issuetype', 'status', 'worklog'];

/** The epics in a Jira space that the user can see, in key order. */
export function findEpics(projectKey, fields) {
  return searchIssues(`project = "${projectKey}" AND issuetype = Epic ORDER BY key ASC`, fields);
}

/**
 * The epics in a Jira space as projects (see buildProjectList): key, summary,
 * status, number of work items, hours inside the period and linked Confluence
 * pages. Also returns the epics and their child work items as Jira sent them.
 */
export async function loadClaimProjects(projectKey, period) {
  const epics = await findEpics(projectKey, ['summary', 'status', 'worklog']);
  if (!epics.length) return { epics, children: [], projects: [] };

  // Child work items, 50 epics per search to keep the JQL short.
  const children = [];
  for (let i = 0; i < epics.length; i += 50) {
    const keys = epics.slice(i, i + 50).map((epic) => epic.key);
    children.push(...(await searchIssues(`parent in (${keys.join(', ')}) ORDER BY key ASC`, CHILD_FIELDS)));
  }

  // All worklogs (search results hold at most 20 per item), and each epic's links.
  await mapWithLimit([...epics, ...children], PARALLEL_CALLS, completeIssue);
  const links = await mapWithLimit(epics, PARALLEL_CALLS, (epic) => getRemoteLinks(epic.key));
  const remoteLinksByEpic = Object.fromEntries(epics.map((epic, i) => [epic.key, links[i]]));

  return { epics, children, projects: buildProjectList({ epics, children, remoteLinksByEpic, period }) };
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
