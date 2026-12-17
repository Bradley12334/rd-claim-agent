/**
 * Scores the agent's saved assessments against an answer key, for
 * scripts/eval.mjs. Everything here is a pure function (no files, no Forge),
 * so the unit tests in test/score.test.mjs run it with plain Node.
 *
 * The inputs:
 *   exported: the JSON from the Settings tab's Show saved assessments button
 *             (buildAssessmentExport in src/lib/assessments.js)
 *   answers:  seed/answer-labels.json: whether each project (P1 to P8)
 *             qualifies, and a label for each work item (P1-1 and so on),
 *             some of them marked borderline
 *   keyMap:   seed/key-map.json: the Jira key each ref got when the seed
 *             script loaded the sample data onto the site
 *   titles:   { ref: title } from seed/fernhill-labs.json, for the report
 *
 * The scores:
 *   Projects: an assessment agrees when "matches" meets a project that
 *   qualifies, or "does not match" meets one that doesn't. "unclear" and a
 *   missing assessment are misses.
 *
 *   Work items: precision and recall on "counts toward the claim" (direct or
 *   indirect) over the clear-cut work items. Direct against indirect is not a
 *   miss, because both count. A missing label is wrong whatever the answer:
 *   a false negative when the work item counts, a false positive when it
 *   doesn't. Borderline work items are left out of the scores and listed
 *   apart, with the agent's label and reason.
 */

/**
 * The format name buildAssessmentExport (src/lib/assessments.js) writes into
 * every export. It is repeated here so the script loads nothing from src/;
 * test/score.test.mjs checks that the two stay the same.
 */
export const EXPORT_FORMAT = 'rd-claim-agent saved assessments, version 1';

/** Labels that count toward the claim. */
export const COUNTING_LABELS = ['direct', 'indirect'];

/** True when a label counts toward the claim. */
export function countsTowardClaim(label) {
  return COUNTING_LABELS.includes(label);
}

/**
 * Reads the export: the text copied from the Settings tab, or the parsed
 * object. Returns { ok: true, exported } or { ok: false, error }.
 */
export function readExport(input) {
  let data = input;
  if (typeof input === 'string') {
    try {
      data = JSON.parse(input);
    } catch (err) {
      return { ok: false, error: `The file is not valid JSON (${err.message}). Copy the whole box from the Settings tab again.` };
    }
  }
  if (!data || typeof data !== 'object' || !Array.isArray(data.assessments)) {
    return { ok: false, error: 'The file has no "assessments" list. Copy the whole box under Show saved assessments on the Settings tab.' };
  }
  if (data.format !== undefined && data.format !== EXPORT_FORMAT) {
    return { ok: false, error: `The file says it is "${data.format}", but this script reads "${EXPORT_FORMAT}".` };
  }
  return { ok: true, exported: data };
}

/** { ref: title } for every project and work item in the sample data (seed/fernhill-labs.json). */
export function titlesFromSeed(data) {
  const titles = {};
  for (const project of data?.projects ?? []) {
    if (project?.ref) titles[project.ref] = project.epic?.summary ?? '';
    for (const issue of project?.issues ?? []) {
      if (issue?.ref) titles[issue.ref] = issue.summary ?? '';
    }
  }
  return titles;
}

/** The project ref a work item ref belongs to: "P1-6" belongs to "P1". */
export function projectRefOf(ref) {
  return String(ref).split('-')[0];
}

/** a / b, or null when b is 0. */
function ratio(a, b) {
  return b ? a / b : null;
}

/**
 * Compares the export with the answer key. Returns:
 *   projects:  { total, agree, rows: [{ ref, key, title, expected, agent, agrees, reason, answerWhy, decision }] }
 *   workItems: { clearCut, borderline, tp, fp, fn, tn, missing, precision, recall, rows }
 *              (precision and recall are between 0 and 1, or null)
 *   borderline: the borderline rows
 *   misses:    { projects, workItems }: the rows that disagree (clear-cut work items only)
 *   notInAnswerKey: Jira keys the export labels that the answer key doesn't know
 */
export function scoreAssessments({ exported, answers, keyMap, titles = {} }) {
  const assessments = exported?.assessments ?? [];
  const byEpic = new Map(assessments.map((item) => [item.epicKey, item]));
  const labelsByKey = new Map();
  for (const item of assessments) {
    for (const entry of item.issueLabels ?? []) labelsByKey.set(entry.key, entry);
  }

  // Projects: one row per project in the answer key.
  const projectRows = Object.entries(answers?.projects ?? {}).map(([ref, answer]) => {
    const key = keyMap[ref] ?? null;
    const saved = key ? byEpic.get(key) : undefined;
    const expected = answer.qualifies ? 'matches' : 'does not match';
    const agent = saved?.assessment ?? null;
    return {
      ref,
      key,
      title: titles[ref] || saved?.epicSummary || '',
      expected,
      agent,
      agrees: agent === expected,
      reason: saved?.testsSummary ?? '',
      answerWhy: answer.why ?? '',
      decision: saved?.decision ?? null,
    };
  });

  // Work items: one row per work item in the answer key.
  const itemRows = Object.entries(answers?.issues ?? {}).map(([ref, answer]) => {
    const key = keyMap[ref] ?? null;
    const epicKey = keyMap[projectRefOf(ref)] ?? null;
    const entry = key ? labelsByKey.get(key) : undefined;
    let missingWhy = null;
    if (!entry) {
      if (!key) missingWhy = 'no Jira key for it in seed/key-map.json';
      else if (!byEpic.has(epicKey)) missingWhy = `no saved assessment of ${epicKey ?? projectRefOf(ref)}`;
      else missingWhy = 'the saved assessment has no label for it';
    }
    const expectedCounts = countsTowardClaim(answer.label);
    const agentCounts = entry ? countsTowardClaim(entry.label) : null;
    return {
      ref,
      key,
      title: titles[ref] ?? '',
      borderline: Boolean(answer.borderline),
      expected: answer.label,
      agent: entry?.label ?? null,
      confidence: entry?.confidence ?? null,
      reason: entry?.reason ?? '',
      missingWhy,
      expectedCounts,
      agentCounts,
      correct: Boolean(entry) && agentCounts === expectedCounts,
      answerWhy: answer.why ?? '',
    };
  });

  // Precision and recall over the clear-cut work items.
  const clearCut = itemRows.filter((row) => !row.borderline);
  const tally = { tp: 0, fp: 0, fn: 0, tn: 0, missing: 0 };
  for (const row of clearCut) {
    if (row.agent === null) {
      tally.missing += 1;
      if (row.expectedCounts) tally.fn += 1;
      else tally.fp += 1;
    } else if (row.agentCounts && row.expectedCounts) tally.tp += 1;
    else if (row.agentCounts) tally.fp += 1;
    else if (row.expectedCounts) tally.fn += 1;
    else tally.tn += 1;
  }

  const known = new Set(Object.values(keyMap));
  return {
    projects: {
      total: projectRows.length,
      agree: projectRows.filter((row) => row.agrees).length,
      rows: projectRows,
    },
    workItems: {
      clearCut: clearCut.length,
      borderline: itemRows.length - clearCut.length,
      ...tally,
      precision: ratio(tally.tp, tally.tp + tally.fp),
      recall: ratio(tally.tp, tally.tp + tally.fn),
      rows: itemRows,
    },
    borderline: itemRows.filter((row) => row.borderline),
    misses: {
      projects: projectRows.filter((row) => !row.agrees),
      workItems: clearCut.filter((row) => !row.correct),
    },
    notInAnswerKey: [...labelsByKey.keys()].filter((key) => !known.has(key)),
  };
}

/* ------------------------------------------------------------------ */
/* The report                                                          */
/* ------------------------------------------------------------------ */

/** "93%", or "n/a" when there is nothing to divide by. */
export function percentText(value) {
  return value === null || value === undefined ? 'n/a' : `${Math.round(value * 100)}%`;
}

/** "17 December 2026" from an ISO date and time. */
function dayText(iso) {
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? String(iso)
    : date.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
}

/** A table cell: one line, with pipes escaped so they don't split the cell. */
function cell(value) {
  return String(value ?? '').replace(/\s+/g, ' ').replace(/\|/g, '\\|').trim();
}

/** "P1-6 (FL-7) Load test ..." */
function itemName(row) {
  return `**${row.ref}${row.key ? ` (${row.key})` : ''}** ${row.title}`.trim();
}

/** What the agent said about a work item: "direct, high confidence" or why there is no label. */
function agentLabelText(row) {
  if (row.agent === null) return `no label (${row.missingWhy})`;
  return row.confidence ? `${row.agent}, ${row.confidence} confidence` : row.agent;
}

/** A multi-line text as a Markdown quote, or a note that there is none. */
function quoted(text, indent = '') {
  const lines = String(text ?? '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  if (!lines.length) return `${indent}> (none given)`;
  return lines.map((line) => `${indent}> ${line}`).join('\n');
}

/**
 * The report as Markdown, printed by scripts/eval.mjs and saved next to the
 * input file.
 *
 *   score:     from scoreAssessments
 *   exported:  the export, for its Jira space and time
 *   inputName: the input file's name, such as before.json
 *   scoredAt:  an ISO date and time
 */
export function renderReport(score, { exported = {}, inputName = 'the export', scoredAt } = {}) {
  const { projects, workItems, borderline, misses } = score;
  const out = [];

  out.push(`# Agent accuracy: ${inputName}`, '');
  out.push(
    `Scored on ${dayText(scoredAt)} against seed/answer-labels.json. The assessments were saved in Jira space ${exported.projectKey ?? 'unknown'} ` +
      `and exported at ${exported.exportedAt ?? 'an unknown time'}.`,
    ''
  );

  out.push('## Scores', '');
  out.push(`- Project assessments that agree with the answer key: **${projects.agree} of ${projects.total}**`);
  out.push(
    `- Precision on "counts toward the claim": **${percentText(workItems.precision)}** ` +
      `(${workItems.tp} of the ${workItems.tp + workItems.fp} work items the agent counted do count)`
  );
  out.push(
    `- Recall on "counts toward the claim": **${percentText(workItems.recall)}** ` +
      `(the agent counted ${workItems.tp} of the ${workItems.tp + workItems.fn} work items that count)`
  );
  out.push('');
  out.push(
    `Precision and recall cover the ${workItems.clearCut} clear-cut work items; the ${workItems.borderline} borderline ones are listed ` +
      'separately below. "unclear" and a missing assessment count as misses, and so does a missing work item label.'
  );
  if (workItems.missing) {
    out.push('', `${workItems.missing} clear-cut work item(s) had no label, and each is scored as wrong.`);
  }
  out.push('');

  out.push('## Projects', '');
  out.push('| Ref | Jira | Project | Answer key | Agent | Agrees |', '| --- | --- | --- | --- | --- | --- |');
  for (const row of projects.rows) {
    out.push(`| ${cell(row.ref)} | ${cell(row.key ?? '')} | ${cell(row.title)} | ${row.expected} | ${row.agent ?? 'no assessment'} | ${row.agrees ? 'yes' : '**no**'} |`);
  }
  out.push('');

  out.push('## Clear-cut work items: counts toward the claim', '');
  out.push('| | Counts in the answer key | Doesn\'t count in the answer key |', '| --- | --- | --- |');
  out.push(`| The agent counts it | ${workItems.tp} | ${workItems.fp} |`);
  out.push(`| The agent doesn't count it, or gave no label | ${workItems.fn} | ${workItems.tn} |`);
  out.push('');

  out.push('## Borderline work items', '');
  if (!borderline.length) out.push('None.');
  for (const row of borderline) {
    out.push(`- ${itemName(row)}: agent ${agentLabelText(row)}; answer key ${row.expected}.`);
    if (row.reason) out.push(`  - Agent's reason: ${row.reason}`);
    if (row.answerWhy) out.push(`  - Answer key: ${row.answerWhy}`);
  }
  out.push('');

  out.push('## Misses', '', '### Projects', '');
  if (!misses.projects.length) out.push('None.');
  for (const row of misses.projects) {
    out.push(`- **${row.ref}${row.key ? ` (${row.key})` : ''}** ${row.title}: answer key ${row.expected}, agent ${row.agent ?? 'no saved assessment'}.`);
    if (row.agent) {
      out.push("  - Agent's reason:", quoted(row.reason, '    '));
    }
    if (row.answerWhy) out.push(`  - Answer key: ${row.answerWhy}`);
  }
  out.push('', '### Work items', '');
  if (!misses.workItems.length) out.push('None.');
  for (const row of misses.workItems) {
    out.push(`- ${itemName(row)}: answer key ${row.expected}, agent ${agentLabelText(row)}.`);
    if (row.reason) out.push(`  - Agent's reason: ${row.reason}`);
    if (row.answerWhy) out.push(`  - Answer key: ${row.answerWhy}`);
  }
  if (score.notInAnswerKey?.length) {
    out.push('', `Labels for work items the answer key doesn't know, left out of the scores: ${score.notInAnswerKey.join(', ')}.`);
  }
  out.push('');
  return out.join('\n');
}
