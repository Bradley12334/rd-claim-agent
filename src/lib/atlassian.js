/**
 * Calls to the Jira and Confluence REST APIs, made as the person using the
 * app (asUser), so they only ever see what that person is allowed to see.
 *
 * The first time someone uses the app, and again after the app asks for new
 * permissions, Forge needs their consent. Until then asUser() calls throw
 * NeedsAuthenticationError. Callers must let that error through, because
 * Forge uses it to show the person an "Allow access" prompt.
 */
import api, { route } from '@forge/api';
import { isPartial } from './build.js';
import { apiErrorSentence, errorDetail } from './messages.js';

/** Stop reading search results after this many work items, to stay inside Forge's time limit. */
const MAX_SEARCH_RESULTS = 1000;

/**
 * An error answer from Jira or Confluence. Its message is a plain sentence
 * (src/lib/messages.js); status is the HTTP status, what names the call and
 * detail holds the short messages from a JSON answer, never HTML.
 */
export class ProductApiError extends Error {
  constructor(message, status, { what = '', detail = '' } = {}) {
    super(message);
    this.name = 'ProductApiError';
    this.status = status;
    this.what = what;
    this.detail = detail;
  }
}

/**
 * Returns the JSON body of a successful response, or throws ProductApiError
 * with a plain sentence. what names the call, such as "Reading FL-1".
 */
export async function readJson(res, what) {
  if (res.ok) return res.status === 204 ? null : res.json();
  let detail = '';
  try {
    detail = errorDetail(await res.text());
  } catch {
    // No body to read.
  }
  throw new ProductApiError(apiErrorSentence({ what, status: res.status, detail }), res.status, { what, detail });
}

const JSON_HEADERS = { Accept: 'application/json' };

/**
 * Runs a JQL search and returns every matching issue with the given fields,
 * following Jira's page tokens (POST /rest/api/3/search/jql).
 */
export async function searchIssues(jql, fields) {
  const issues = [];
  let nextPageToken;
  do {
    const res = await api.asUser().requestJira(route`/rest/api/3/search/jql`, {
      method: 'POST',
      headers: { ...JSON_HEADERS, 'Content-Type': 'application/json' },
      body: JSON.stringify({ jql, fields, maxResults: 100, ...(nextPageToken ? { nextPageToken } : {}) }),
    });
    const page = await readJson(res, 'Searching Jira');
    issues.push(...(page?.issues ?? []));
    nextPageToken = page?.isLast === false || (page?.isLast === undefined && page?.nextPageToken) ? page.nextPageToken : undefined;
  } while (nextPageToken && issues.length < MAX_SEARCH_RESULTS);
  return issues;
}

/** Reads one issue with the given fields (GET /rest/api/3/issue/{key}). */
export async function getIssue(issueKey, fields) {
  const res = await api.asUser().requestJira(route`/rest/api/3/issue/${issueKey}?fields=${fields.join(',')}`, {
    headers: JSON_HEADERS,
  });
  return readJson(res, `Reading ${issueKey}`);
}

/**
 * Reads a Jira space (project) as the user (GET /rest/api/3/project/{key}).
 * Jira answers 404 when the user can't see it.
 */
export async function getProject(projectKey) {
  const res = await api.asUser().requestJira(route`/rest/api/3/project/${projectKey}`, { headers: JSON_HEADERS });
  return readJson(res, `Reading Jira space ${projectKey}`);
}

/** Every worklog on an issue, page by page (GET /rest/api/3/issue/{key}/worklog). */
export async function getAllWorklogs(issueKey) {
  const worklogs = [];
  for (;;) {
    const res = await api
      .asUser()
      .requestJira(route`/rest/api/3/issue/${issueKey}/worklog?startAt=${worklogs.length}&maxResults=1000`, { headers: JSON_HEADERS });
    const page = await readJson(res, `Reading the worklogs of ${issueKey}`);
    const batch = page?.worklogs ?? [];
    worklogs.push(...batch);
    if (!batch.length || worklogs.length >= (page?.total ?? 0)) return worklogs;
  }
}

/** Every comment on an issue, oldest first, page by page (GET /rest/api/3/issue/{key}/comment). */
export async function getAllComments(issueKey) {
  const comments = [];
  for (;;) {
    const res = await api
      .asUser()
      .requestJira(route`/rest/api/3/issue/${issueKey}/comment?startAt=${comments.length}&maxResults=100&orderBy=created`, {
        headers: JSON_HEADERS,
      });
    const page = await readJson(res, `Reading the comments of ${issueKey}`);
    const batch = page?.comments ?? [];
    comments.push(...batch);
    if (!batch.length || comments.length >= (page?.total ?? 0)) return comments;
  }
}

/**
 * Search results and issue reads hold at most 20 worklogs per issue. This
 * fetches the rest (and the rest of the comments) when Jira says there are more.
 */
export async function completeIssue(issue) {
  const fields = issue?.fields ?? {};
  if (isPartial(fields.worklog)) {
    fields.worklog = { ...fields.worklog, worklogs: await getAllWorklogs(issue.key) };
  }
  if (isPartial(fields.comment)) {
    fields.comment = { ...fields.comment, comments: await getAllComments(issue.key) };
  }
  return issue;
}

/** The links from an issue to pages outside Jira (GET /rest/api/3/issue/{key}/remotelink). */
export async function getRemoteLinks(issueKey) {
  const res = await api.asUser().requestJira(route`/rest/api/3/issue/${issueKey}/remotelink`, { headers: JSON_HEADERS });
  const links = await readJson(res, `Reading the links of ${issueKey}`);
  return Array.isArray(links) ? links : [];
}

/** A Confluence page with its body in storage format (GET /wiki/api/v2/pages/{id}). */
export async function getConfluencePage(pageId) {
  const res = await api
    .asUser()
    .requestConfluence(route`/wiki/api/v2/pages/${pageId}?body-format=storage`, { headers: JSON_HEADERS });
  const page = await readJson(res, `Reading Confluence page ${pageId}`);
  return { id: page?.id, title: page?.title, storage: page?.body?.storage?.value ?? '' };
}

/**
 * The person using the app, as Jira knows them: { accountId, displayName }
 * (GET /rest/api/3/myself, scope read:jira-user). Used to answer the agent
 * with a readable name. The name is never stored: records keep only the
 * account ID, and names are looked up when they are shown.
 */
export async function getCurrentUser() {
  const res = await api.asUser().requestJira(route`/rest/api/3/myself`, { headers: JSON_HEADERS });
  const me = await readJson(res, 'Reading your Jira profile');
  return { accountId: me?.accountId ?? null, displayName: me?.displayName ?? null };
}

/**
 * A person's current name in Jira, from their account ID (GET /rest/api/3/user,
 * scope read:jira-user), or null if Jira gives none. The app stores account IDs
 * only and looks names up like this when it shows them, as Atlassian's user
 * privacy guidelines recommend.
 */
export async function getDisplayName(accountId) {
  const res = await api.asUser().requestJira(route`/rest/api/3/user?accountId=${accountId}`, { headers: JSON_HEADERS });
  const user = await readJson(res, 'Reading a person in Jira');
  return user?.displayName ?? null;
}
