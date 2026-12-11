/**
 * The Rovo actions the agent calls.
 *
 *   listClaimProjects:   the epics in a Jira space, with hours in a period (GET)
 *   getProjectEvidence:  the work items, comments and linked pages of one epic (GET)
 *   recordAssessments:   saves the agent's assessment of one epic, once the
 *                        user agrees with it (UPDATE)
 *   getSavedAssessments: the saved assessments for a Jira space (GET)
 *   calculateProjectCosts: hours and staff costs of the approved projects, and
 *                        which ones HMRC's form must describe (GET)
 *   draftForm:           lays the agent's answers for those projects out as a
 *                        Confluence draft page under HMRC's headings (CREATE)
 *
 * Each action receives `payload`: the inputs from the manifest plus
 * payload.context, which Rovo fills in from the page the user is on. Forge
 * passes a second argument with who is calling (principal.accountId). Whatever
 * an action returns goes back to the agent as its result. Problems come back
 * as { error } in plain words, so the agent can explain them, except missing
 * consent (see runAction).
 *
 * Jira and Confluence are read as the user. All the shaping of the data
 * happens in pure functions in src/lib, which have unit tests.
 */
import { roundHours } from './lib/period.js';
import { choosePeriod, PERIOD_SOURCES } from './lib/settings.js';
import { chooseProjectKey, cleanKey, isIssueKey, isProjectKey } from './lib/projectKey.js';
import { buildEvidenceThatFits, mapWithLimit } from './lib/build.js';
import { confluencePagesFromRemoteLinks } from './lib/links.js';
import { completeIssue, getCurrentUser, getIssue, getRemoteLinks, searchIssues } from './lib/atlassian.js';
import {
  LIMITS,
  assessmentForAgent,
  buildAssessmentRecord,
  cleanLines,
  labelCounts,
  missingTests,
  normaliseAssessment,
  parseIssueLabels,
} from './lib/assessments.js';
import { getSettings, saveAssessment } from './lib/store.js';
import { describeError, isConsentError } from './lib/errors.js';
import { costsForAgent } from './costs.js';
import { buildDraft, buildSources, draftForAgent, parseAnswers, renderDraft } from './form.js';
import { createPage, findPageByTitle, findSpace, updatePage } from './lib/confluencePages.js';
import { PARALLEL_CALLS, findEpics, loadClaimProjects, loadCosts, loadLinkedPages, loadSavedForEpics, readLinkedPage } from './claims.js';

/** The issue fields get-project-evidence reads for the epic and each work item. */
const EVIDENCE_FIELDS = ['summary', 'issuetype', 'status', 'labels', 'description', 'comment', 'worklog'];

/* ------------------------------------------------------------------ */
/* list-claim-projects                                                 */
/* ------------------------------------------------------------------ */

/**
 * Lists the epics in a Jira space, one per project, with their status, number
 * of child work items, hours logged inside the period and linked Confluence pages.
 * Without dates it uses the claim period saved on the R&D claim page's
 * Settings tab; if none is saved, the hours cover every worklog.
 */
export async function listClaimProjects(payload) {
  return runAction('list-claim-projects', async () => {
    const chosen = chooseSpace(payload);
    if (chosen.error) return chosen;
    const period = choosePeriod(payload, await getSettings(chosen.key));
    if (!period.ok) return { error: period.error };

    console.log(`list-claim-projects: space ${chosen.key} (${chosen.source}), ${period.start ? `${period.start} to ${period.end}` : 'all dates'}`);
    const { projects } = await loadClaimProjects(chosen.key, period);

    const result = {
      projectKey: chosen.key,
      projectKeySource: chosen.source,
      period: { start: period.start, end: period.end },
      periodSource: period.source,
      hoursCover: hoursCover(period),
      epicCount: projects.length,
    };
    if (!projects.length) {
      return { ...result, totalHoursInPeriod: 0, epics: [], note: `Jira space ${chosen.key} has no epics that you can see.` };
    }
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
 * Without dates the hours cover the claim period saved on the Settings tab,
 * or all worklogs if none is saved.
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
    const period = choosePeriod(payload, await getSettings(epicKey.split('-')[0]));
    if (!period.ok) return { error: period.error };

    console.log(`get-project-evidence: ${epicKey}, ${period.start ? `${period.start} to ${period.end}` : 'all dates'}`);

    // 1. The epic and its child work items, with every worklog and comment.
    const epic = await getIssue(epicKey, EVIDENCE_FIELDS);
    const children = await searchIssues(`parent = ${epicKey} ORDER BY key ASC`, EVIDENCE_FIELDS);
    await mapWithLimit([epic, ...children], PARALLEL_CALLS, completeIssue);

    // 2. The Confluence pages linked to the epic. A page that can't be read is
    //    reported with the reason instead of stopping the whole answer.
    const linkedPages = confluencePagesFromRemoteLinks(await getRemoteLinks(epicKey));
    const pages = await mapWithLimit(linkedPages, PARALLEL_CALLS, readLinkedPage);

    const evidence = buildEvidenceThatFits({ epic, children, pages, period });
    return { ...evidence, hoursCover: hoursCover(period), periodSource: period.source };
  });
}

/* ------------------------------------------------------------------ */
/* record-assessments                                                  */
/* ------------------------------------------------------------------ */

/**
 * Saves the agent's assessment of one epic, after the user agreed with it:
 * the overall assessment, a line per HMRC test, warnings, and a label for each
 * child work item (issueLabelsJson). Checks everything before saving, and
 * saves nothing if any of it is wrong. Saving replaces the epic's earlier
 * assessment and clears the team's decision on it.
 */
export async function recordAssessments(payload, requestContext) {
  return runAction('record-assessments', async () => {
    const epicKey = cleanKey(payload?.epicKey);
    if (!epicKey) return { error: 'Nothing was saved: no epicKey was given. Pass the key of the epic, such as FL-1.' };
    if (!isIssueKey(epicKey)) return { error: `Nothing was saved: "${epicKey}" is not a work item key. Keys look like FL-1.` };
    const assessment = normaliseAssessment(payload?.assessment);
    if (!assessment) {
      return { error: 'Nothing was saved: assessment must be one of: matches, does not match, unclear.' };
    }
    const testsSummary = cleanLines(payload?.testsSummary, LIMITS.testsSummary);
    if (!testsSummary) {
      return {
        error:
          'Nothing was saved: testsSummary is empty. Give one line per test, starting Advance:, Uncertainty: and ' +
          'Resolution:, each followed by met, not met or unclear and a short reason.',
      };
    }
    const missing = missingTests(testsSummary);
    if (missing.length) {
      return {
        error:
          `Nothing was saved: testsSummary gives no result for ${missing.join(', ')}. Put each test on its own line, ` +
          'starting Advance:, Uncertainty: and Resolution:, each followed by met, not met or unclear and a short reason.',
      };
    }

    // The epic and its work items, read as the user, so nobody can save an
    // assessment of an epic they can't see.
    const epic = await getIssue(epicKey, ['summary', 'issuetype', 'project']);
    const type = epic?.fields?.issuetype;
    if (!isEpic(type)) {
      return { error: `Nothing was saved: ${epicKey} is a ${type?.name ?? 'work item'}, not an epic. Assessments are saved per epic.` };
    }
    const children = await searchIssues(`parent = ${epicKey} ORDER BY key ASC`, ['summary']);
    const labels = parseIssueLabels(payload?.issueLabelsJson, { epicKey, childKeys: children.map((child) => child.key) });
    if (!labels.ok) return { error: labels.error };

    const savedBy = await whoIsAsking(payload, requestContext);
    const record = buildAssessmentRecord({
      epic: { key: epicKey, summary: epic.fields?.summary ?? '', projectKey: epic.fields?.project?.key ?? epicKey.split('-')[0] },
      assessment,
      testsSummary,
      warnings: payload?.warnings,
      labels: labels.labels,
      unlabelled: labels.unlabelled,
      savedBy,
      savedAt: new Date().toISOString(),
    });
    await saveAssessment(record);
    console.log(`record-assessments: saved ${epicKey} (${assessment}) with ${labels.labels.length} labels`);

    return {
      saved: true,
      epicKey,
      epicSummary: record.epicSummary,
      assessment,
      tests: record.tests,
      warnings: record.warnings,
      labelCounts: labelCounts(record.issueLabels),
      unlabelled: record.unlabelled,
      savedBy: savedBy.displayName ?? savedBy.accountId ?? 'unknown',
      savedAt: record.savedAt,
      note: [
        'Saved for the team and its adviser to review on the R&D claim page in this Jira space.',
        'Any earlier approval or rejection of this epic was cleared, because a new assessment needs a fresh decision.',
        record.unlabelled.length ? `These work items have no label yet: ${record.unlabelled.join(', ')}.` : '',
      ]
        .filter(Boolean)
        .join(' '),
    };
  });
}

/* ------------------------------------------------------------------ */
/* get-saved-assessments                                               */
/* ------------------------------------------------------------------ */

/**
 * The saved assessments for the epics in a Jira space that the user can see,
 * with who saved each one and when, and the team's decision if there is one.
 */
export async function getSavedAssessments(payload) {
  return runAction('get-saved-assessments', async () => {
    const chosen = chooseSpace(payload);
    if (chosen.error) return chosen;

    const epics = await findEpics(chosen.key, ['summary']);
    const { records, decisions, hiddenCount } = await loadSavedForEpics(
      chosen.key,
      epics.map((epic) => epic.key)
    );
    const saved = epics.filter((epic) => records[epic.key]);

    return {
      projectKey: chosen.key,
      projectKeySource: chosen.source,
      savedCount: saved.length,
      assessments: saved.map((epic) => assessmentForAgent(records[epic.key], decisions[epic.key])),
      notAssessedYet: epics.filter((epic) => !records[epic.key]).map((epic) => ({ key: epic.key, summary: epic.fields?.summary ?? '' })),
      timesAreIn: 'UTC',
      ...(hiddenCount
        ? { note: `${hiddenCount} more saved assessment(s) are for epics the user can't see or that no longer exist, so they are left out.` }
        : {}),
      reminder: "These are the agent's saved comparisons with HMRC's guidance. The team and its adviser decide.",
    };
  });
}

/* ------------------------------------------------------------------ */
/* calculate-costs                                                     */
/* ------------------------------------------------------------------ */

/**
 * Totals the hours and staff costs of the projects the team approved on the
 * R&D claim page, with the claim period and rates saved on its Settings tab,
 * and says which projects HMRC's Additional Information Form must describe.
 * The figures come from src/costs.js; the agent only repeats them.
 */
export async function calculateProjectCosts(payload) {
  return runAction('calculate-costs', async () => {
    const chosen = chooseSpace(payload);
    if (chosen.error) return chosen;
    console.log(`calculate-costs: space ${chosen.key} (${chosen.source})`);

    const costs = await loadCosts(chosen.key);
    if (!costs.ok) return { error: costs.error };
    return costsForAgent({
      result: costs.result,
      projectKey: chosen.key,
      period: { ...costs.period, source: PERIOD_SOURCES.saved },
      defaultRate: costs.settings.defaultRate,
      ownRates: costs.settings.rates.length,
    });
  });
}

/* ------------------------------------------------------------------ */
/* draft-form                                                          */
/* ------------------------------------------------------------------ */

/**
 * Lays the agent's answers to the first five headings of HMRC's Additional
 * Information Form out as a Confluence page, for the projects the cost rules
 * chose, with every source as a numbered footnote. The sixth heading comes
 * from the cost rules. The page goes in the Confluence space saved on the
 * Settings tab, titled with the claim period; if it exists, this adds a
 * version. The page is a draft for the team and its adviser: its warning
 * panel says a qualified person must review it before it is filed.
 */
export async function draftForm(payload) {
  return runAction('draft-form', async () => {
    const chosen = chooseSpace(payload);
    if (chosen.error) return chosen;
    console.log(`draft-form: space ${chosen.key} (${chosen.source})`);

    const costs = await loadCosts(chosen.key);
    if (!costs.ok) return { error: `Nothing was written. ${costs.error}` };
    const { result, settings, period } = costs;
    if (!result.chosen.keys.length) {
      return {
        error:
          'Nothing was written: no project counts yet, so there is nothing for the form to describe. A project counts once its ' +
          'saved assessment says the evidence matches the tests and the team approves it on the R&D claim page.',
      };
    }
    const answers = parseAnswers(payload?.answersJson, { chosenKeys: result.chosen.keys });
    if (!answers.ok) return { error: answers.error };

    const spaceKey = settings.confluenceSpaceKey || chosen.key;
    const space = await findSpace(spaceKey);
    if (!space) {
      return {
        error:
          `Nothing was written: there is no Confluence space with key ${spaceKey} that the user can see. ` +
          'Check the Confluence space key on the Settings tab of the R&D claim page.',
      };
    }

    // The chosen epics' linked pages are read too, so a citation may use the
    // page's own title as well as the title on the link.
    const chosenEpics = costs.epics.filter((epic) => result.chosen.keys.includes(epic.key));
    const readPages = await loadLinkedPages(chosenEpics, costs.remoteLinksByEpic);
    const pagesByEpic = Object.fromEntries(
      costs.epics.map((epic) => {
        const links = confluencePagesFromRemoteLinks(costs.remoteLinksByEpic[epic.key]);
        const read = readPages[epic.key] ?? [];
        return [epic.key, links.map((link, i) => ({ title: link.title, url: link.url, otherTitles: read[i]?.title ? [read[i].title] : [] }))];
      })
    );
    const firstPageUrl = Object.values(pagesByEpic).flat()[0]?.url;
    const siteBase = space.siteBase || originOf(payload?.context?.jira?.url) || originOf(firstPageUrl);

    const sources = buildSources({ epics: costs.epics, children: costs.children, pagesByEpic, siteBase });
    const draft = buildDraft({ projects: answers.projects, costs: result, period, sources });
    const storage = renderDraft(draft);
    const existing = await findPageByTitle(space.id, draft.title);
    const written = existing
      ? await updatePage({ pageId: existing.id, title: draft.title, storage, version: existing.version + 1 })
      : await createPage({ spaceId: space.id, title: draft.title, storage });
    const base = written.base || (siteBase ? `${siteBase}/wiki` : '');
    console.log(
      `draft-form: ${existing ? 'updated' : 'created'} page ${written.id} in space ${space.key}: ` +
        `${draft.counts.sentences} sentences, ${draft.counts.cited} with sources, ${draft.counts.footnotes} footnotes`
    );
    return draftForAgent({
      draft,
      spaceKey: space.key,
      page: {
        title: draft.title,
        url: written.webui ? `${base}${written.webui}` : '',
        action: existing ? 'updated' : 'created',
        version: written.version ?? (existing ? existing.version + 1 : 1),
      },
    });
  });
}

/* ------------------------------------------------------------------ */
/* Shared                                                              */
/* ------------------------------------------------------------------ */

/** The https origin of an address, such as https://example.atlassian.net, or ''. */
function originOf(url) {
  try {
    const parsed = new URL(String(url ?? ''));
    return parsed.protocol === 'https:' ? parsed.origin : '';
  } catch {
    return '';
  }
}

/** Which worklogs the hours cover, in words for the agent. */
function hoursCover(period) {
  if (!period.start) {
    return (
      'all worklogs, because no dates were given and no claim period is saved: ask the user for the first and last day of ' +
      'their accounting period before talking about hours, or suggest saving it on the Settings tab of the R&D claim page'
    );
  }
  return `worklogs starting from ${period.start} to ${period.end}, both days included (${period.source})`;
}

/** The Jira space an action works on: the one named in the request, or the one the user is looking at. */
function chooseSpace(payload) {
  const chosen = chooseProjectKey(payload?.projectKey, payload?.context);
  if (!chosen) {
    return { error: 'No Jira space was named and the page gives none. Ask the user which Jira space to use, such as FL.' };
  }
  if (!isProjectKey(chosen.key)) return { error: `"${chosen.key}" is not a Jira space key. Keys look like FL.` };
  return chosen;
}

/** True for Jira's Epic type (hierarchy level 1 in company-managed and team-managed spaces). */
function isEpic(type) {
  return type?.hierarchyLevel === 1 || /^epic$/i.test(type?.name ?? '');
}

/**
 * Who is using the chat: the account ID from Forge's context, never from the
 * action's inputs, plus the person's name from Jira for readable answers.
 */
async function whoIsAsking(payload, requestContext) {
  const accountId = requestContext?.principal?.accountId ?? payload?.context?.accountId ?? requestContext?.accountId ?? null;
  let me = null;
  try {
    me = await getCurrentUser();
  } catch (err) {
    if (isConsentError(err)) throw err;
    console.warn('Could not read the current user:', err?.message ?? err);
  }
  const sameUser = me && (!accountId || me.accountId === accountId);
  return { accountId: accountId ?? me?.accountId ?? null, displayName: sameUser ? me.displayName : null };
}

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
