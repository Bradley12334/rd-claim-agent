/**
 * Backend code for the R&D Claim Agent Forge app. The manifest points every
 * handler at this file.
 *
 *   1. ping: a Rovo action the agent calls to show which Jira space it can see.
 *   2. The Rovo actions that read the team's records and save assessments.
 *      Their code is in actions.js; they are re-exported here.
 *   3. handler: the resolver behind the "R&D claim" project page, with
 *      getProjectsOverview (the Projects tab, with the rule-based checks),
 *      decideAssessment (the Approve and Reject buttons), getCosts (the
 *      Costs tab), and getSettings and saveSettings (the Settings tab).
 */
import Resolver from '@forge/resolver';
import { cleanKey, isIssueKey, projectKeyFromContext } from './lib/projectKey.js';
import { roundHours } from './lib/period.js';
import { buildDecisionRecord, buildOverviewRows, readDecision } from './lib/assessments.js';
import { buildSettingsRecord, effectiveSettings, readSettingsInput } from './lib/settings.js';
import { getAssessment, saveDecision, saveSettings } from './lib/store.js';
import { getCurrentUser, getIssue, getProject } from './lib/atlassian.js';
import { describeError, isConsentError } from './lib/errors.js';
import { STAFF_COSTS_ONLY } from './costs.js';
import { checksForEpics, loadClaimProjects, loadCosts, loadLinkedPages, loadSavedForEpics, loadSettings } from './claims.js';

export {
  listClaimProjects,
  getProjectEvidence,
  recordAssessments,
  getSavedAssessments,
  calculateProjectCosts,
  draftForm,
} from './actions.js';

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
 * claim period, linked Confluence pages, work items, the saved assessment,
 * the team's decision on it, and the rule-based checks from src/checks.js.
 * It uses the same code as list-claim-projects and get-saved-assessments,
 * and reads Jira and Confluence as the user. The claim period is the one
 * saved on the Settings tab, or the last calendar year until one is saved.
 * If the user hasn't yet allowed the app's newest permissions, the
 * NeedsAuthenticationError this throws makes Forge show the "Allow access" prompt.
 */
resolver.define('getProjectsOverview', async ({ context }) => {
  const projectKey = context?.extension?.project?.key;
  if (!projectKey) {
    return { ok: false, error: 'This page did not receive a Jira space key.' };
  }
  try {
    const { settings } = await loadSettings(projectKey);
    const period = settings.period;
    const { epics, children, projects, remoteLinksByEpic } = await loadClaimProjects(projectKey, period, { withText: true });
    const [{ records, decisions }, pagesByEpic] = await Promise.all([
      loadSavedForEpics(
        projectKey,
        projects.map((project) => project.key)
      ),
      loadLinkedPages(epics, remoteLinksByEpic),
    ]);
    const checks = checksForEpics({ epics, children, pagesByEpic, period });
    const rows = buildOverviewRows({ projects, children, records, decisions }).map((row) => ({
      ...row,
      checks: checks[row.key]?.checks ?? [],
    }));
    return {
      ok: true,
      projectKey,
      period: { start: period.start, end: period.end },
      periodSource: settings.periodSource,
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

/**
 * The Costs tab: the cost rules from src/costs.js run on the approved
 * assessments, the hours in the saved claim period and the saved rates, the
 * same as the calculate-costs action.
 */
resolver.define('getCosts', async ({ context }) => {
  const projectKey = context?.extension?.project?.key;
  if (!projectKey) return { ok: false, error: 'This page did not receive a Jira space key.' };
  try {
    const costs = await loadCosts(projectKey);
    if (!costs.ok) return { ok: false, needsSettings: true, error: costs.error };
    return {
      ok: true,
      projectKey,
      period: costs.period,
      defaultRate: costs.settings.defaultRate,
      ownRates: costs.settings.rates.length,
      result: costs.result,
      note: STAFF_COSTS_ONLY,
    };
  } catch (err) {
    if (isConsentError(err)) throw err;
    console.error('getCosts failed:', err);
    return { ok: false, error: describeError(err) };
  }
});

/** The Settings tab: what is saved for this Jira space, with defaults for anything missing. */
resolver.define('getSettings', async ({ context }) => {
  const projectKey = context?.extension?.project?.key;
  if (!projectKey) return { ok: false, error: 'This page did not receive a Jira space key.' };
  try {
    const { settings } = await loadSettings(projectKey);
    return { ok: true, projectKey, settings };
  } catch (err) {
    console.error('getSettings failed:', err);
    return { ok: false, error: describeError(err) };
  }
});

/**
 * Saves the Settings tab. payload: { periodStart, periodEnd, defaultRate,
 * rates: [{ accountId, rate }], confluenceSpaceKey }. Everything is checked
 * first and nothing is saved if any of it is wrong. Who saved comes from
 * Forge's context, never from the page. The person must be able to see the
 * Jira space.
 */
resolver.define('saveSettings', async ({ payload, context }) => {
  const projectKey = context?.extension?.project?.key;
  const accountId = context?.accountId;
  if (!projectKey || !accountId) {
    return { ok: false, errors: ["The page couldn't tell who you are or which Jira space this is. Reload it and try again."] };
  }
  const input = readSettingsInput(payload, { projectKey });
  if (!input.ok) return { ok: false, errors: input.errors };
  try {
    await getProject(projectKey);
    const record = buildSettingsRecord({ projectKey, settings: input.settings, savedBy: accountId, savedAt: new Date().toISOString() });
    await saveSettings(record);
    console.log(`saveSettings: ${projectKey} ${record.periodStart} to ${record.periodEnd}, ${record.rates.length} own rates`);
    return { ok: true, settings: effectiveSettings(record, { projectKey }) };
  } catch (err) {
    if (isConsentError(err)) throw err;
    console.error('saveSettings failed:', err);
    return { ok: false, errors: [describeError(err)] };
  }
});

// Forge looks up resolver definitions through this export (manifest: index.handler).
export const handler = resolver.getDefinitions();
