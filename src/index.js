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
 *      Costs tab), createFormDraft (the Create form draft button),
 *      getSettings and saveSettings (the Settings tab), and
 *      exportAssessments (the Settings tab's Show saved assessments button).
 *
 * Costs and the form draft are only ever run by a person pressing a button
 * on the page, with fixed rules (src/costs.js and src/form.js). The agent
 * has no action for them.
 */
import Resolver from '@forge/resolver';
import { cleanKey, isIssueKey, projectKeyFromContext } from './lib/projectKey.js';
import { roundHours } from './lib/period.js';
import { buildAssessmentExport, buildDecisionRecord, buildOverviewRows, currentDecision, readDecision } from './lib/assessments.js';
import { buildSettingsRecord, effectiveSettings, readSettingsInput } from './lib/settings.js';
import { getAssessment, saveDecision, saveSettings } from './lib/store.js';
import { getIssue, getProject } from './lib/atlassian.js';
import { describeError, isConsentError } from './lib/errors.js';
import { draftSpaceError, draftWriteError } from './lib/messages.js';
import { STAFF_COSTS_ONLY } from './costs.js';
import { buildDraft, draftSummary, renderDraft } from './form.js';
import { createPage, findPageByTitle, findSpace, updatePage } from './lib/confluencePages.js';
import {
  checksForEpics,
  childrenByEpic,
  findEpics,
  liveNames,
  loadClaimProjects,
  loadCosts,
  loadLinkedPages,
  loadSavedForEpics,
  loadSettings,
} from './claims.js';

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

  // Best source: the page the user is on (project key, issue key or page address).
  const found = projectKeyFromContext(context);
  // Only the space key goes in the logs, never the rest of the page context.
  console.log(`ping: ${found ? `space ${found.key} (${found.source})` : 'no space in the page context'}`);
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
 * saved on the Settings tab, or the 12 months up to today until one is saved.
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

    const decision = buildDecisionRecord({
      epicKey,
      decision: choice.decision,
      reason: choice.reason,
      decidedBy: { accountId },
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
 * assessments, the hours in the saved claim period and the saved rates.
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

/** The https origin of an address, such as https://example.atlassian.net, or ''. */
function originOf(url) {
  try {
    const parsed = new URL(String(url ?? ''));
    return parsed.protocol === 'https:' ? parsed.origin : '';
  } catch {
    return '';
  }
}

/**
 * The Create form draft button on the Costs tab. For each project the cost
 * rules chose, it lays the team's own records out under the six headings of
 * HMRC's Additional Information Form (src/form.js): under each heading it
 * quotes the parts of the records that may help, word for word, each linked
 * to its source, and the sixth heading gets the Costs tab's figures. Nothing
 * is written by AI. The page goes in the Confluence space saved on the
 * Settings tab, written as the person who pressed the button; if a page with
 * the same title is there, this adds a version.
 */
resolver.define('createFormDraft', async ({ context }) => {
  const projectKey = context?.extension?.project?.key;
  if (!projectKey || !context?.accountId) {
    return { ok: false, error: "The page couldn't tell who you are or which Jira space this is. Reload it and try again." };
  }
  try {
    const costs = await loadCosts(projectKey, { withText: true });
    if (!costs.ok) return { ok: false, needsSettings: true, error: `Nothing was written. ${costs.error}` };
    const { result, settings, period, epics, children, remoteLinksByEpic, records, decisions } = costs;
    if (!result.chosen.keys.length) {
      return {
        ok: false,
        error:
          'Nothing was written: no project counts yet, so there is nothing for the form to describe. A project counts once its ' +
          'saved assessment says the evidence matches the tests and the team approves it on the Projects tab.',
      };
    }

    const spaceKey = settings.confluenceSpaceKey || projectKey;
    let space;
    try {
      space = await findSpace(spaceKey);
    } catch (err) {
      if (isConsentError(err)) throw err;
      console.warn(`createFormDraft: could not reach Confluence space ${spaceKey}:`, err?.message ?? err);
      return { ok: false, error: draftSpaceError({ spaceKey, status: err?.status, sentence: describeError(err) }) };
    }
    if (!space) {
      return {
        ok: false,
        error:
          `Nothing was written: there is no Confluence space with key ${spaceKey} that you can see. ` +
          'Check the Confluence space key on the Settings tab.',
      };
    }

    const epicByKey = new Map(epics.map((epic) => [epic.key, epic]));
    const chosenEpics = result.chosen.keys.map((key) => epicByKey.get(key)).filter(Boolean);
    const pagesByEpic = await loadLinkedPages(chosenEpics, remoteLinksByEpic);
    const groups = childrenByEpic(children);
    const firstPageUrl = Object.values(pagesByEpic).flat()[0]?.url;
    const siteBase = space.siteBase || originOf(firstPageUrl);

    const chosen = chosenEpics.map((epic) => ({
      epic,
      children: groups.get(epic.key) ?? [],
      pages: pagesByEpic[epic.key] ?? [],
      record: records[epic.key] ?? null,
      decision: currentDecision(records[epic.key], decisions[epic.key]),
    }));
    // Who approved each assessment, by their current name: records keep account IDs only.
    const names = await liveNames(chosen.map((project) => project.decision?.decidedBy));
    const draft = buildDraft({ projects: chosen, costs: result, period, siteBase, names });
    const storage = renderDraft(draft);
    let existing;
    let written;
    try {
      existing = await findPageByTitle(space.id, draft.title);
      written = existing
        ? await updatePage({ pageId: existing.id, title: draft.title, storage, version: existing.version + 1 })
        : await createPage({ spaceId: space.id, title: draft.title, storage });
    } catch (err) {
      if (isConsentError(err)) throw err;
      console.warn(`createFormDraft: could not write the page in space ${space.key}:`, err?.message ?? err);
      return { ok: false, error: draftWriteError({ spaceKey: space.key, status: err?.status, sentence: describeError(err) }) };
    }
    const base = written.base || (siteBase ? `${siteBase}/wiki` : '');
    const page = {
      title: draft.title,
      url: written.webui ? `${base}${written.webui}` : '',
      action: existing ? 'updated' : 'created',
      version: written.version ?? (existing ? existing.version + 1 : 1),
    };
    console.log(
      `createFormDraft: ${page.action} page ${written.id} in space ${space.key} for ${result.chosen.keys.join(', ')}: ` +
        `${draft.counts.quotes} quotes, ${draft.counts.footnotes} sources`
    );
    return { ok: true, ...draftSummary({ draft, page, spaceKey: space.key }) };
  } catch (err) {
    if (isConsentError(err)) throw err;
    console.error('createFormDraft failed:', err);
    return { ok: false, error: `The draft could not be made. ${describeError(err)}` };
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

/**
 * The Settings tab's Show saved assessments button: every saved assessment in
 * this Jira space, with its work item labels, as JSON for the page to show in
 * a box to copy from (see buildAssessmentExport). Only epics the person can
 * see in Jira are included, because the epics are found as the user. Saved
 * to a file, the JSON is scored on the person's own computer with
 * scripts/eval.mjs, so the answer key never goes near the site.
 */
resolver.define('exportAssessments', async ({ context }) => {
  const projectKey = context?.extension?.project?.key;
  if (!projectKey) return { ok: false, error: 'This page did not receive a Jira space key.' };
  try {
    const epics = await findEpics(projectKey, ['summary']);
    const { records, decisions } = await loadSavedForEpics(
      projectKey,
      epics.map((epic) => epic.key)
    );
    const data = buildAssessmentExport({ projectKey, epics, records, decisions, exportedAt: new Date().toISOString() });
    console.log(`exportAssessments: ${projectKey} ${data.savedCount} assessments, ${data.labelCount} labels`);
    return { ok: true, data };
  } catch (err) {
    if (isConsentError(err)) throw err;
    console.error('exportAssessments failed:', err);
    return { ok: false, error: describeError(err) };
  }
});

// Forge looks up resolver definitions through this export (manifest: index.handler).
export const handler = resolver.getDefinitions();
