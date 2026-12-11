/**
 * The cost rules behind the Costs tab and the calculate-costs action.
 *
 * Pure functions with no Forge imports, so the unit tests can run them with
 * plain Node (npm test). Nothing here reads Jira or storage: src/claims.js
 * gathers the data and passes it in.
 *
 * The rules:
 *
 *   1. A project (an epic) counts only when its saved assessment says
 *      "matches" and the team approved that assessment. Every other epic is
 *      listed with the reason it doesn't count.
 *   2. A project's hours are the hours logged inside the claim period on its
 *      work items labelled direct or indirect. The high figure counts all of
 *      them; the low figure counts only those whose label has high
 *      confidence. Cost is hours times the rate of the person who logged
 *      them, or the default rate.
 *   3. Which projects HMRC's Additional Information Form must describe, from
 *      https://www.gov.uk/guidance/submit-detailed-information-before-you-claim-research-and-development-rd-tax-relief
 *      With 1 to 3 qualifying projects, all of them. With 4 or more, 3 or
 *      more projects that together account for at least half of the
 *      qualifying expenditure: here, the fewest that do, largest first. If
 *      that would take more than 10, the 10 with the highest expenditure.
 *      Ranking and choosing use the high figure; a warning says when the
 *      chosen projects cover less than half on the low figure.
 *
 * Money is kept in whole pence (integers) so totals never drift; the
 * format helpers at the end turn it into pounds for people to read.
 */
import { currentDecision } from './lib/assessments.js';
import { worklogDate } from './lib/period.js';

/** HMRC's guidance on the Additional Information Form, where the project rule comes from. */
export const AIF_GUIDANCE_URL =
  'https://www.gov.uk/guidance/submit-detailed-information-before-you-claim-research-and-development-rd-tax-relief';

/** Why an epic doesn't count, in words for the page and the agent. */
export const NOT_COUNTED = {
  'not assessed': 'Not assessed yet.',
  'does not match': 'The saved assessment says the evidence does not match the tests.',
  unclear: 'The saved assessment says it is unclear.',
  'waiting for approval': 'The assessment says it matches the tests, but the team has not approved it yet.',
  rejected: 'The team rejected the saved assessment.',
  'no counting hours': 'Approved, but no hours were logged in the claim period on work items labelled direct or indirect.',
};

/** Under the Costs tab's table and in calculate-costs' answer. */
export const STAFF_COSTS_ONLY = 'Staff costs only. Add subcontractor, software, cloud and other qualifying costs with your adviser.';

/* ------------------------------------------------------------------ */
/* Rule 1: which epics count                                           */
/* ------------------------------------------------------------------ */

/**
 * Why a project doesn't count, as a key of NOT_COUNTED, or null when it
 * counts (its assessment says matches and the team approved it). A rejection
 * wins over everything else, because the team has said no.
 */
export function reasonNotCounted({ assessment, decision }) {
  if (!assessment) return 'not assessed';
  if (decision === 'rejected') return 'rejected';
  if (assessment === 'does not match') return 'does not match';
  if (assessment === 'unclear') return 'unclear';
  if (assessment !== 'matches') return 'not assessed';
  if (decision !== 'approved') return 'waiting for approval';
  return null;
}

/* ------------------------------------------------------------------ */
/* Rule 2: hours and cost of one project                               */
/* ------------------------------------------------------------------ */

const emptySum = () => ({ hours: 0, pence: 0 });

/**
 * The high and low figures of one counting project.
 *
 *   project.labels: [{ key, label, confidence }] from the saved assessment
 *   project.hours:  [{ key, accountId, hours }] logged in the claim period
 *   rateFor:        accountId -> pounds an hour
 *
 * Returns { high, low, indirectHigh, indirectLow, unlabelled }, each figure
 * { hours, pence }, and unlabelled as [{ key, hours }] for work items that
 * logged hours but have no label in the saved assessment.
 */
export function projectFigures(project, rateFor) {
  const labels = new Map((project?.labels ?? []).map((item) => [item.key, item]));
  const sums = { high: emptySum(), low: emptySum(), indirectHigh: emptySum(), indirectLow: emptySum() };
  const unlabelled = new Map();
  const add = (sum, hours, pence) => {
    sum.hours += hours;
    sum.pence += pence;
  };

  for (const entry of project?.hours ?? []) {
    const hours = Number(entry?.hours) || 0;
    if (hours <= 0) continue;
    const label = labels.get(entry.key);
    if (!label) {
      unlabelled.set(entry.key, (unlabelled.get(entry.key) ?? 0) + hours);
      continue;
    }
    if (label.label !== 'direct' && label.label !== 'indirect') continue;

    const pence = Math.round(hours * rateFor(entry.accountId) * 100);
    const sure = label.confidence === 'high';
    add(sums.high, hours, pence);
    if (sure) add(sums.low, hours, pence);
    if (label.label === 'indirect') {
      add(sums.indirectHigh, hours, pence);
      if (sure) add(sums.indirectLow, hours, pence);
    }
  }

  const tidy = (sum) => ({ hours: roundHours(sum.hours), pence: sum.pence });
  return {
    high: tidy(sums.high),
    low: tidy(sums.low),
    indirectHigh: tidy(sums.indirectHigh),
    indirectLow: tidy(sums.indirectLow),
    unlabelled: [...unlabelled].map(([key, hours]) => ({ key, hours: roundHours(hours) })),
  };
}

/* ------------------------------------------------------------------ */
/* Rule 3: which projects the form must describe                       */
/* ------------------------------------------------------------------ */

/** Orders work item keys by space, then number: FL-9 before FL-10. */
export function compareKeys(a, b) {
  const [spaceA, numberA] = String(a).split('-');
  const [spaceB, numberB] = String(b).split('-');
  if (spaceA !== spaceB) return spaceA < spaceB ? -1 : 1;
  return Number(numberA) - Number(numberB);
}

/**
 * Ranks counting projects by high cost, largest first. Ties go to the higher
 * low figure, then to the lower epic key, so the order is always the same.
 */
export function rankProjects(projects) {
  return [...projects].sort((a, b) => b.high.pence - a.high.pence || b.low.pence - a.low.pence || compareKeys(a.key, b.key));
}

/**
 * Picks the projects the form must describe from projects already ranked by
 * rankProjects. Returns { chosen: [keys], rule: { id, text } }.
 */
export function chooseProjects(ranked) {
  const count = ranked.length;
  if (!count) {
    return {
      chosen: [],
      rule: {
        id: 'none',
        text:
          "No project counts yet, so there is nothing for the form to describe. A project counts once its saved assessment says it matches the tests and the team approves it.",
      },
    };
  }
  if (count <= 3) {
    return {
      chosen: ranked.map((project) => project.key),
      rule: {
        id: 'all',
        text: `With ${count === 1 ? 'one qualifying project' : `${count} qualifying projects`}, HMRC's guidance says to describe ${count === 1 ? 'it' : 'each one'} on the Additional Information Form.`,
      },
    };
  }

  // 4 or more: the fewest projects, at least 3, that together reach half of
  // the qualifying expenditure. Sums are whole pence, so "at least half" is
  // an exact comparison: chosen * 2 >= total.
  const total = ranked.reduce((sum, project) => sum + project.high.pence, 0);
  const chosen = [];
  let covered = 0;
  for (const project of ranked) {
    if (chosen.length >= 3 && covered * 2 >= total) break;
    chosen.push(project.key);
    covered += project.high.pence;
  }

  const half =
    "HMRC's guidance says to describe 3 or more projects that together account for at least half of the qualifying expenditure. These are the fewest that do, largest first.";
  if (count <= 10) {
    return { chosen, rule: { id: 'half', text: `With ${count} qualifying projects (4 to 10), ${half}` } };
  }
  if (chosen.length <= 10) {
    return { chosen, rule: { id: 'half', text: `With ${count} qualifying projects (more than 10), ${half}` } };
  }
  return {
    chosen: ranked.slice(0, 10).map((project) => project.key),
    rule: {
      id: 'top-10',
      text:
        `With ${count} qualifying projects, more than 10 would be needed to reach half of the qualifying expenditure, ` +
        "so HMRC's guidance says to describe the 10 with the highest qualifying expenditure.",
    },
  };
}

/* ------------------------------------------------------------------ */
/* All three rules together                                            */
/* ------------------------------------------------------------------ */

/**
 * Works out each project's hours and cost range, which projects count, and
 * which ones the form must describe.
 *
 *   projects:    [{ key, summary, assessment, decision, labels, hours, epicHours }]
 *                assessment: matches | does not match | unclear | null
 *                decision:   approved | rejected | null (the team's decision on that assessment)
 *                labels:     [{ key, label, confidence }] from the saved assessment
 *                hours:      [{ key, accountId, hours }] logged in the claim period
 *                epicHours:  hours in the claim period logged on the epic itself
 *   defaultRate: pounds an hour for anyone without their own rate
 *   rates:       { [accountId]: pounds an hour }, optional
 *
 * Returns {
 *   projects:   the counting projects, largest first: key, summary, rank,
 *               hoursLow, hoursHigh, costLowPence, costHighPence, indirect
 *               figures, share (of the total high cost) and chosen,
 *   notCounted: [{ key, summary, reason, text }],
 *   totals:     { hoursLow, hoursHigh, costLowPence, costHighPence },
 *   chosen:     { keys, costLowPence, costHighPence, shareHigh, shareLow },
 *   rule:       { id, text },
 *   warnings:   [sentences]
 * }
 */
export function calculateCosts({ projects = [], defaultRate, rates = {} }) {
  const rateFor = (accountId) => {
    const own = rates?.[accountId];
    return Number.isFinite(own) && own > 0 ? own : defaultRate;
  };

  const counting = [];
  const notCounted = [];
  const warnings = [];

  for (const project of projects) {
    let reason = reasonNotCounted(project);
    const figures = reason ? null : projectFigures(project, rateFor);
    if (figures && figures.high.hours <= 0) reason = 'no counting hours';
    if (reason) {
      notCounted.push({ key: project.key, summary: project.summary ?? '', reason, text: NOT_COUNTED[reason] });
      continue;
    }

    counting.push({ key: project.key, summary: project.summary ?? '', ...figures });
    if (figures.unlabelled.length) {
      const hours = roundHours(figures.unlabelled.reduce((sum, item) => sum + item.hours, 0));
      const keys = figures.unlabelled.map((item) => item.key).join(', ');
      warnings.push(
        `${project.key}: ${keys} logged ${formatHours(hours)} in the claim period but ${figures.unlabelled.length === 1 ? 'has' : 'have'} ` +
          `no label in the saved assessment, so those hours don't count. Ask R&D Claim Agent to assess ${project.key} again.`
      );
    }
    if (Number(project.epicHours) > 0) {
      warnings.push(
        `${project.key}: ${formatHours(project.epicHours)} logged on the epic itself don't count, because labels are given per work item. ` +
          'Log time on the work items instead.'
      );
    }
  }

  const ranked = rankProjects(counting);
  const { chosen, rule } = chooseProjects(ranked);
  const chosenSet = new Set(chosen);

  const sum = (list, pick) => list.reduce((total, project) => total + pick(project), 0);
  const totals = {
    hoursLow: roundHours(sum(ranked, (p) => p.low.hours)),
    hoursHigh: roundHours(sum(ranked, (p) => p.high.hours)),
    costLowPence: sum(ranked, (p) => p.low.pence),
    costHighPence: sum(ranked, (p) => p.high.pence),
  };
  const picked = ranked.filter((project) => chosenSet.has(project.key));
  const chosenLow = sum(picked, (p) => p.low.pence);
  const chosenHigh = sum(picked, (p) => p.high.pence);
  const shareLow = totals.costLowPence > 0 ? chosenLow / totals.costLowPence : null;

  if (ranked.length && totals.costLowPence === 0) {
    warnings.push(
      'No counting work item has a high-confidence label, so the low figure is £0. Check the labels with your adviser.'
    );
  } else if (shareLow !== null && chosenLow * 2 < totals.costLowPence) {
    warnings.push(
      `On the low figure, which counts only high-confidence labels, the chosen projects cover ${formatPercent(shareLow)} of the cost, ` +
        'less than half. Check the medium and low confidence labels with your adviser before relying on this choice.'
    );
  }

  return {
    projects: ranked.map((project, index) => ({
      key: project.key,
      summary: project.summary,
      rank: index + 1,
      hoursLow: project.low.hours,
      hoursHigh: project.high.hours,
      costLowPence: project.low.pence,
      costHighPence: project.high.pence,
      indirect: {
        hoursLow: project.indirectLow.hours,
        hoursHigh: project.indirectHigh.hours,
        costLowPence: project.indirectLow.pence,
        costHighPence: project.indirectHigh.pence,
      },
      share: totals.costHighPence > 0 ? project.high.pence / totals.costHighPence : 0,
      chosen: chosenSet.has(project.key),
    })),
    notCounted,
    totals,
    chosen: {
      keys: picked.map((project) => project.key),
      costLowPence: chosenLow,
      costHighPence: chosenHigh,
      shareHigh: totals.costHighPence > 0 ? chosenHigh / totals.costHighPence : 0,
      shareLow,
    },
    rule,
    warnings,
  };
}

/* ------------------------------------------------------------------ */
/* Building the input from Jira data                                   */
/* ------------------------------------------------------------------ */

/**
 * Hours logged on one Jira issue inside the period, per person, as a Map of
 * accountId to hours. A worklog counts when the day it starts is inside the
 * period, both ends included, the same rule as everywhere else in the app.
 */
export function hoursByPerson(issue, period) {
  const seconds = new Map();
  for (const worklog of issue?.fields?.worklog?.worklogs ?? []) {
    const day = worklogDate(worklog);
    if (!day || (period?.start && day < period.start) || (period?.end && day > period.end)) continue;
    const who = worklog?.author?.accountId ?? 'unknown';
    seconds.set(who, (seconds.get(who) ?? 0) + (Number(worklog.timeSpentSeconds) || 0));
  }
  return new Map([...seconds].map(([who, total]) => [who, total / 3600]));
}

/**
 * Builds calculateCosts' projects from what Jira and the store returned.
 *
 *   epics:     the epics, with fields summary and worklog
 *   children:  their work items, with fields parent and worklog (worklogs carry author.accountId)
 *   records:   { [epicKey]: saved assessment }
 *   decisions: { [epicKey]: saved decision }
 *   period:    { start, end } as YYYY-MM-DD
 */
export function costInputsFromJira({ epics = [], children = [], records = {}, decisions = {}, period }) {
  const byEpic = new Map();
  for (const child of children) {
    const parentKey = child?.fields?.parent?.key;
    if (!parentKey) continue;
    if (!byEpic.has(parentKey)) byEpic.set(parentKey, []);
    byEpic.get(parentKey).push(child);
  }

  return epics.map((epic) => {
    const record = records[epic.key] ?? null;
    const decision = currentDecision(record, decisions[epic.key]);
    const hours = [];
    for (const child of byEpic.get(epic.key) ?? []) {
      for (const [accountId, value] of hoursByPerson(child, period)) hours.push({ key: child.key, accountId, hours: value });
    }
    const epicHours = [...hoursByPerson(epic, period).values()].reduce((sum, value) => sum + value, 0);
    return {
      key: epic.key,
      summary: epic.fields?.summary ?? '',
      assessment: record?.assessment ?? null,
      decision: decision?.decision ?? null,
      labels: record?.issueLabels ?? [],
      hours,
      epicHours: roundHours(epicHours),
    };
  });
}

/* ------------------------------------------------------------------ */
/* What the agent gets back                                            */
/* ------------------------------------------------------------------ */

/**
 * calculate-costs' answer to the agent: every figure already formatted, so
 * the agent repeats numbers rather than working them out.
 *
 *   result:      from calculateCosts
 *   period:      { start, end, source }
 *   defaultRate: pounds an hour
 *   ownRates:    how many people have their own rate
 */
export function costsForAgent({ result, projectKey, period, defaultRate, ownRates = 0 }) {
  const range = (low, high, format) => (low === high ? format(high) : `${format(low)} to ${format(high)}`);
  return {
    projectKey,
    period: { start: period.start, end: period.end },
    periodSource: period.source,
    rates: `${formatPounds(Math.round(defaultRate * 100))} an hour by default` + (ownRates ? `; ${ownRates} ${ownRates === 1 ? 'person has' : 'people have'} their own rate` : ''),
    howTheFiguresWork:
      'Only epics whose saved assessment says matches and that the team approved count. Hours are those logged inside the period on ' +
      'work items labelled direct or indirect. The high figure counts all of them, the low figure only high-confidence labels. ' +
      "Cost is hours times each person's rate.",
    countingProjects: result.projects.map((project) => ({
      epicKey: project.key,
      summary: project.summary,
      hours: range(project.hoursLow, project.hoursHigh, formatHours),
      staffCost: range(project.costLowPence, project.costHighPence, formatPounds),
      shareOfTotal: formatPercent(project.share),
      onTheForm: project.chosen,
    })),
    total: {
      hours: range(result.totals.hoursLow, result.totals.hoursHigh, formatHours),
      staffCost: range(result.totals.costLowPence, result.totals.costHighPence, formatPounds),
    },
    projectsTheFormMustDescribe: result.chosen.keys,
    shareTheyCover:
      result.chosen.keys.length && result.chosen.shareLow !== null
        ? `${formatPercent(result.chosen.shareHigh)} of the high figure and ${formatPercent(result.chosen.shareLow)} of the low figure`
        : formatPercent(result.chosen.shareHigh),
    rule: result.rule.text,
    guidance: AIF_GUIDANCE_URL,
    notCounted: result.notCounted.map((item) => ({ epicKey: item.key, summary: item.summary, why: item.text })),
    warnings: result.warnings,
    note: STAFF_COSTS_ONLY,
    reminder: 'These figures come from the decisions the team made on the R&D claim page. The team and its adviser decide what to claim.',
  };
}

/* ------------------------------------------------------------------ */
/* Formatting                                                          */
/* ------------------------------------------------------------------ */

/** Rounds hours to two decimal places. */
export function roundHours(hours) {
  return Math.round((Number(hours) || 0) * 100) / 100;
}

/** 21330 as "21,330", without relying on the runtime's locale data. */
function withCommas(number) {
  const [whole, fraction] = String(number).split('.');
  return whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (fraction ? `.${fraction}` : '');
}

/** Whole pence as whole pounds: 2133000 gives "£21,330". */
export function formatPounds(pence) {
  return `£${withCommas(Math.round((Number(pence) || 0) / 100))}`;
}

/** 0.831 gives "83%". */
export function formatPercent(ratio) {
  return `${Math.round((Number(ratio) || 0) * 100)}%`;
}

/** 474 gives "474 h", 12.5 gives "12.5 h". */
export function formatHours(hours) {
  return `${withCommas(roundHours(hours))} h`;
}
