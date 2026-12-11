/**
 * Where saved assessments and decisions live: the Forge key-value store
 * (@forge/kvs, scope storage:app). The app's storage belongs to this
 * installation of the app, so only code in this app can read it; callers
 * check in Jira, as the user, that the user can see an epic before showing
 * anything stored for it.
 *
 *   assessment:<epicKey>  the agent's saved assessment of one epic
 *   decision:<epicKey>    the team's decision on that assessment
 */
import { kvs, WhereConditions } from '@forge/kvs';
import { assessmentKey, assessmentPrefix, decisionKey, decisionPrefix } from './assessments.js';

/** Results per page when listing by prefix, and the most pages read (1,000 records). */
const PAGE_SIZE = 20;
const MAX_PAGES = 50;

/** Every value whose key starts with prefix, following the store's cursors. */
async function listByPrefix(prefix) {
  const values = [];
  let cursor;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    let query = kvs.query().where('key', WhereConditions.beginsWith(prefix)).limit(PAGE_SIZE);
    if (cursor) query = query.cursor(cursor);
    const { results = [], nextCursor } = await query.getMany();
    values.push(...results.map((result) => result.value));
    if (!nextCursor) break;
    cursor = nextCursor;
  }
  return values;
}

/**
 * Saves an assessment, replacing any earlier one for the epic, and clears the
 * decision on the earlier one: the team has to look at the new assessment.
 */
export async function saveAssessment(record) {
  await kvs.set(assessmentKey(record.epicKey), record);
  await kvs.delete(decisionKey(record.epicKey));
}

/** The saved assessment of one epic, or undefined. */
export function getAssessment(epicKey) {
  return kvs.get(assessmentKey(epicKey));
}

/** Saves the team's decision on an assessment, replacing any earlier one. */
export function saveDecision(record) {
  return kvs.set(decisionKey(record.epicKey), record);
}

/** All saved assessments and decisions for epics in one Jira space. */
export async function listStoredForProject(projectKey) {
  const [assessments, decisions] = await Promise.all([
    listByPrefix(assessmentPrefix(projectKey)),
    listByPrefix(decisionPrefix(projectKey)),
  ]);
  return { assessments, decisions };
}
