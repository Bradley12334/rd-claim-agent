/**
 * The Rovo actions that read the team's own records. The agent calls them;
 * they only read Jira and Confluence and never change anything.
 *
 *   listClaimProjects:  the epics in a Jira space, with hours in a period
 *   getProjectEvidence: the work items, comments and linked pages of one epic
 *
 * Each action receives `payload`: the inputs from the manifest (projectKey,
 * epicKey, periodStart, periodEnd) plus payload.context, which Rovo fills in
 * from the page the user is on. Whatever an action returns goes back to the
 * agent as its result. Problems come back as { error } in plain words, so the
 * agent can explain them, except missing consent (see runAction).
 *
 * All the shaping of the data happens in pure functions in src/lib, which
 * have unit tests. This file only fetches.
 */
import { NeedsAuthenticationError } from '@forge/api';
import { readPeriod, roundHours } from './lib/period.js';
import { chooseProjectKey, cleanKey, isIssueKey, isProjectKey } from './lib/projectKey.js';
import { buildEvidenceThatFits, buildProjectList, mapWithLimit } from './lib/build.js';
import { confluencePagesFromRemoteLinks } from './lib/links.js';
import {
  ProductApiError,
  completeIssue,
  getConfluencePage,
  getIssue,
  getRemoteLinks,
  searchIssues,
} from './lib/atlassian.js';

/** How many Jira or Confluence calls to run at the same time. */
const PARALLEL_CALLS = 5;

/** The issue fields get-project-evidence reads for the epic and each work item. */
const EVIDENCE_FIELDS = ['summary', 'issuetype', 'status', 'labels', 'description', 'comment', 'worklog'];

/* ------------------------------------------------------------------ */
/* list-claim-projects                                                 */
/* ------------------------------------------------------------------ */

/**
 * Lists the epics in a Jira space, one per project, with their status, number
 * of child work items, hours logged inside the period and linked Confluence pages.
 */
export async function listClaimProjects(payload) {
  return runAction('list-claim-projects', async () => {
    const chosen = chooseProjectKey(payload?.projectKey, payload?.context);
    if (!chosen) {
      return { error: 'No Jira space was named and the page gives none. Ask the user which Jira space to use, such as FL.' };
    }
    if (!isProjectKey(chosen.key)) {
      return { error: `"${chosen.key}" is not a Jira space key. Keys look like FL.` };
    }
    const period = readPeriod(payload?.periodStart, payload?.periodEnd);
    if (!period.ok) return { error: period.error };

    console.log(`list-claim-projects: space ${chosen.key} (${chosen.source}), ${period.start} to ${period.end}`);

    // 1. The epics in the space.
    const epics = await searchIssues(`project = "${chosen.key}" AND issuetype = Epic ORDER BY key ASC`, [
      'summary',
      'status',
      'worklog',
    ]);

    const result = {
      projectKey: chosen.key,
      projectKeySource: chosen.source,
      period: { start: period.start, end: period.end },
      hoursCover: `worklogs starting from ${period.start} to ${period.end}, both days included`,
      epicCount: epics.length,
    };
    if (!epics.length) {
      return { ...result, totalHoursInPeriod: 0, epics: [], note: `Jira space ${chosen.key} has no epics that you can see.` };
    }

    // 2. Their child work items, 50 epics per search to keep the JQL short.
    const children = [];
    for (let i = 0; i < epics.length; i += 50) {
      const keys = epics.slice(i, i + 50).map((epic) => epic.key);
      children.push(...(await searchIssues(`parent in (${keys.join(', ')}) ORDER BY key ASC`, ['parent', 'worklog'])));
    }

    // 3. All worklogs (search results hold at most 20 per item), and each epic's links.
    await mapWithLimit([...epics, ...children], PARALLEL_CALLS, completeIssue);
    const links = await mapWithLimit(epics, PARALLEL_CALLS, (epic) => getRemoteLinks(epic.key));
    const remoteLinksByEpic = Object.fromEntries(epics.map((epic, i) => [epic.key, links[i]]));

    const projects = buildProjectList({ epics, children, remoteLinksByEpic, period });
    return {
      ...result,
      totalHoursInPeriod: roundHours(projects.reduce((sum, project) => sum + project.hoursInPeriod, 0)),
      epics: projects,
    };
  });
}

/* ------------------------------------------------------------------ */
/* get-project-evidence                                                */
/* ------------------------------------------------------------------ */

/**
 * Returns the records for one epic: the epic, each child work item with its
 * description, comments and hours, and the text of each linked Confluence page.
 * The period is optional here; without it, hours cover all worklogs.
 */
export async function getProjectEvidence(payload) {
  return runAction('get-project-evidence', async () => {
    const epicKey = cleanKey(payload?.epicKey);
    if (!epicKey) {
      return { error: 'No epic key was given. Call list-claim-projects first to find the key of the project the user means.' };
    }
    if (!isIssueKey(epicKey)) {
      return { error: `"${epicKey}" is not a work item key. Keys look like FL-1.` };
    }
    const period = readPeriod(payload?.periodStart, payload?.periodEnd, { required: false });
    if (!period.ok) return { error: period.error };

    console.log(`get-project-evidence: ${epicKey}, ${period.start ? `${period.start} to ${period.end}` : 'all dates'}`);

    // 1. The epic and its child work items, with every worklog and comment.
    const epic = await getIssue(epicKey, EVIDENCE_FIELDS);
    const children = await searchIssues(`parent = ${epicKey} ORDER BY key ASC`, EVIDENCE_FIELDS);
    await mapWithLimit([epic, ...children], PARALLEL_CALLS, completeIssue);

    // 2. The Confluence pages linked to the epic. A page that can't be read is
    //    reported with the reason instead of stopping the whole answer.
    const linkedPages = confluencePagesFromRemoteLinks(await getRemoteLinks(epicKey));
    const pages = await mapWithLimit(linkedPages, PARALLEL_CALLS, async (link) => {
      try {
        const page = await getConfluencePage(link.pageId);
        return { title: page.title || link.title, url: link.url, storage: page.storage };
      } catch (err) {
        if (isConsentError(err)) throw err;
        console.warn(`get-project-evidence: could not read page ${link.pageId}:`, err?.message ?? err);
        return { title: link.title, url: link.url, error: describeError(err) };
      }
    });

    return buildEvidenceThatFits({ epic, children, pages, period });
  });
}

/* ------------------------------------------------------------------ */
/* Shared                                                              */
/* ------------------------------------------------------------------ */

/**
 * Runs an action's body and turns failures into { error } answers.
 * Missing consent is the exception: NeedsAuthenticationError has to reach
 * Forge, which then asks the user to allow access.
 */
async function runAction(name, body) {
  try {
    return await body();
  } catch (err) {
    if (isConsentError(err)) throw err;
    console.error(`${name} failed:`, err);
    return { error: describeError(err) };
  }
}

function isConsentError(err) {
  return err instanceof NeedsAuthenticationError || err?.name === 'NeedsAuthenticationError' || err?.code === 'NEEDS_AUTHENTICATION_ERR';
}

/** A short explanation of a failed call that the agent can pass on. */
function describeError(err) {
  if (err instanceof ProductApiError) {
    if (err.status === 401 || err.status === 403) {
      return (
        `${err.message}. The user may not have permission to see this, or the app may need their permission again: ` +
        'ask them to open the R&D claim page in the Jira space once and click Allow access if it asks.'
      );
    }
    if (err.status === 404) return `${err.message}. Check the key: it may be wrong, or the user can't see that item.`;
    return err.message;
  }
  return `Unexpected error: ${err?.message ?? String(err)}`;
}
