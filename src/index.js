/**
 * Backend code for the R&D Claim Agent Forge app. The manifest points every
 * handler at this file.
 *
 *   1. ping: a Rovo action the agent calls to show which Jira space it can see.
 *   2. The Rovo actions that read the team's records and save assessments.
 *      Their code is in actions.js; they are re-exported here.
 *   3. handler: the resolver behind the "R&D claim" project page, with
 *      getProjectsOverview (the Projects tab) and decideAssessment (the
 *      Approve and Reject buttons).
 */
import Resolver from '@forge/resolver';
import { cleanKey, isIssueKey, projectKeyFromContext } from './lib/projectKey.js';
import { DEFAULT_CLAIM_PERIOD, roundHours } from './lib/period.js';
import { buildDecisionRecord, buildOverviewRows, readDecision } from './lib/assessments.js';
import { getAssessment, saveDecision } from './lib/store.js';
import { getCurrentUser, getIssue } from './lib/atlassian.js';
import { describeError, isConsentError } from './lib/errors.js';
import { loadClaimProjects, loadSavedForEpics } from './claims.js';

export { listClaimProjects, getProjectEvidence, recordAssessments, getSavedAssessments } from './actions.js';

/* ------------------------------------------------------------------ */
/* 1. Rovo action: ping                                                */
/* ------------------------------------------------------------------ */

/**
 * Forge calls this when the agent runs the "ping" action.
 *
 * payload holds the action inputs (here, an optional projectKey the user typed)
 * plus payload.context, which Rovo fills in when the chat was opened from a
 * Jira page. On an issue it includes context.jira.projectKey and issueKey.
 *
 * Whatever we return (a string or an object) goes back to the agent, which
 * turns it into a chat reply.
 */
export async function ping(payload) {
  const context = payload?.context ?? {};

  // Log what Rovo actually sent, so `forge logs` shows it if the test fails.
  console.log('ping: context keys =', JSON.stringify(Object.keys(context)));
  console.log('ping: context.jira =', JSON.stringify(context.jira ?? {}));

  // Best source: the page the user is on (project key, issue key or page address).
  const found = projectKeyFromContext(context);
  if (found) {
    return `Project key: ${found.key} (${found.source}).`;
  }

  // Last resort: a key the user typed, which the agent passes as an input.
  const typed = typeof payload?.projectKey === 'string' ? payload.projectKey.trim().toUpperCase() : '';
  if (typed) {
    return `No project key in the page context. Using the key you typed: ${typed}.`;
  }

  return 'No Jira project key found. The page context had none and no key was typed.';
}

/* ------------------------------------------------------------------ */
/* 3. Project page resolver                                            */
/* ------------------------------------------------------------------ */

const resolver = new Resolver();

/**
 * The Projects tab: one row per epic in this Jira space, with hours inside the
 * claim period, linked Confluence pages, work items, the saved assessment and
 * the team's decision on it. It uses the same code as list-claim-projects and
 * get-saved-assessments, and reads Jira as the user. If the user hasn't yet
 * allowed the app's newest permissions, the NeedsAuthenticationError this
 * throws makes Forge show the "Allow access" prompt.
 */
resolver.define('getProjectsOverview', async ({ context }) => {
  const projectKey = context?.extension?.project?.key;
  if (!projectKey) {
    return { ok: false, error: 'This page did not receive a Jira space key.' };
  }
  const period = DEFAULT_CLAIM_PERIOD;
  try {
    const { children, projects } = await loadClaimProjects(projectKey, period);
    const { records, decisions } = await loadSavedForEpics(
      projectKey,
      projects.map((project) => project.key)
    );
    const rows = buildOverviewRows({ projects, children, records, decisions });
    return {
      ok: true,
      projectKey,
      period: { start: period.start, end: period.end },
      totalHours: roundHours(rows.reduce((sum, row) => sum + row.hoursInPeriod, 0)),
      rows,
    };
  } catch (err) {
    if (isConsentError(err)) throw err;
    console.error('getProjectsOverview failed:', err);
    return { ok: false, projectKey, error: describeError(err) };
  }
});

/**
 * The Approve and Reject buttons. payload: { epicKey, decision, reason,
 * assessmentSavedAt }. Who decided comes from Forge's context, never from the
 * page. The decision is tied to the assessment the person was looking at: if
 * the agent saved a newer one since, nothing is saved and the page reloads.
 * A later decision replaces an earlier one.
 */
resolver.define('decideAssessment', async ({ payload, context }) => {
  const projectKey = context?.extension?.project?.key;
  const accountId = context?.accountId;
  if (!projectKey || !accountId) {
    return { ok: false, error: "The page couldn't tell who you are. Reload it and try again." };
  }
  const epicKey = cleanKey(payload?.epicKey);
  if (!isIssueKey(epicKey) || !epicKey.startsWith(`${projectKey}-`)) {
    return { ok: false, error: `${epicKey || 'That'} is not a work item in space ${projectKey}.` };
  }
  const choice = readDecision(payload);
  if (!choice.ok) return choice;

  try {
    // The person must be able to see the epic in Jira.
    await getIssue(epicKey, ['summary']);
    const record = await getAssessment(epicKey);
    if (!record) {
      return { ok: false, error: `${epicKey} has no saved assessment to decide on.` };
    }
    if (payload?.assessmentSavedAt && payload.assessmentSavedAt !== record.savedAt) {
      return { ok: false, stale: true, error: `A newer assessment of ${epicKey} was saved since this page loaded. Reload to see it.` };
    }

    let me = null;
    try {
      me = await getCurrentUser();
    } catch (err) {
      if (isConsentError(err)) throw err;
      console.warn('Could not read the current user:', err?.message ?? err);
    }
    const decision = buildDecisionRecord({
      epicKey,
      decision: choice.decision,
      reason: choice.reason,
      decidedBy: { accountId, displayName: me?.accountId === accountId ? me.displayName : null },
      decidedAt: new Date().toISOString(),
      assessmentSavedAt: record.savedAt,
    });
    await saveDecision(decision);
    console.log(`decideAssessment: ${epicKey} ${decision.decision}`);
    return { ok: true, decision };
  } catch (err) {
    if (isConsentError(err)) throw err;
    console.error('decideAssessment failed:', err);
    return { ok: false, error: describeError(err) };
  }
});

// Forge looks up resolver definitions through this export (manifest: index.handler).
export const handler = resolver.getDefinitions();
