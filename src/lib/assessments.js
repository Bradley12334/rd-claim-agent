/**
 * Saved assessments: checking what the agent sends to record-assessments, and
 * shaping what the page and the agent get back.
 *
 * An assessment is the agent's comparison of one epic's evidence with HMRC's
 * published R&D guidance, with a label for each of the epic's work items. The
 * team and its adviser decide; their decision (approved or rejected) is
 * stored next to the assessment and only counts for the assessment it was
 * made on.
 *
 * Everything here is a pure function with no Forge imports, so the unit tests
 * can run it with plain Node (npm test).
 */
import { cleanKey, isIssueKey } from './projectKey.js';

/** The overall assessment of an epic, as stored. */
export const ASSESSMENTS = ['matches', 'does not match', 'unclear'];

/** The label of each work item: directly R&D, a qualifying indirect activity, or neither. */
export const LABELS = ['direct', 'indirect', 'none'];

/** How sure the agent is of a label. */
export const CONFIDENCES = ['high', 'medium', 'low'];

/** HMRC's tests, in the order the agent reports them, and what each can come out as. */
export const TESTS = [
  { id: 'advance', name: 'Advance' },
  { id: 'uncertainty', name: 'Uncertainty' },
  { id: 'resolution', name: 'Resolution' },
];
export const TEST_RESULTS = ['met', 'not met', 'unclear'];

/** What the team can decide about an assessment. */
export const DECISIONS = ['approved', 'rejected'];

/** Text limits, in characters, so a stored assessment stays small. */
export const LIMITS = {
  reason: 300,
  testsSummary: 3000,
  warning: 500,
  warnings: 20,
  labels: 500,
  decisionReason: 500,
};

/** Storage keys. An issue key holds no colon, so these never clash. */
export const assessmentKey = (epicKey) => `assessment:${epicKey}`;
export const decisionKey = (epicKey) => `decision:${epicKey}`;
/** Project keys can't hold a hyphen, so "assessment:FL-" only matches space FL. */
export const assessmentPrefix = (projectKey) => `assessment:${projectKey}-`;
export const decisionPrefix = (projectKey) => `decision:${projectKey}-`;

/* ------------------------------------------------------------------ */
/* Reading the agent's inputs                                          */
/* ------------------------------------------------------------------ */

/** Lower case, single spaces, no full stop or quotes around it. */
function plain(value) {
  return typeof value === 'string'
    ? value
        .toLowerCase()
        .replace(/[’']/g, "'")
        .replace(/^["\s]+|["\s.!]+$/g, '')
        .replace(/\s+/g, ' ')
    : '';
}

/** "Matches the tests", "doesn't match", "Unclear." and the like, as stored. Null if unknown. */
export function normaliseAssessment(value) {
  const text = plain(value);
  if (/^(matches|match|it matches|matches the tests|meets the tests)$/.test(text)) return 'matches';
  if (/^(does not match|doesn't match|do not match|does not match the tests|doesn't match the tests|no match|not a match)$/.test(text)) {
    return 'does not match';
  }
  if (/^(unclear|not clear|it is unclear)$/.test(text)) return 'unclear';
  return null;
}

/** direct, indirect or none. "QIA" and "qualifying indirect activity" count as indirect. Null if unknown. */
export function normaliseLabel(value) {
  const text = plain(value);
  if (text === 'direct') return 'direct';
  if (['indirect', 'qia', 'qualifying indirect', 'qualifying indirect activity'].includes(text)) return 'indirect';
  if (['none', 'neither', 'not r&d'].includes(text)) return 'none';
  return null;
}

/** high, medium or low. Null if unknown. */
export function normaliseConfidence(value) {
  const text = plain(value);
  if (text === 'med') return 'medium';
  return CONFIDENCES.includes(text) ? text : null;
}

/** One line of text, cut to max characters with an ellipsis. '' for anything that isn't text. */
export function oneLine(value, max) {
  if (typeof value !== 'string') return '';
  const text = value.replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

/** Text that keeps its line breaks, with blank lines and trailing spaces removed, cut to max characters. */
export function cleanLines(value, max) {
  if (typeof value !== 'string') return '';
  const text = value
    .split(/\r?\n/)
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

/** Models often wrap JSON in a Markdown code fence or in single backticks. This takes them off. */
export function stripCodeFence(text) {
  return text
    .trim()
    .replace(/^```[a-z]*\s*/i, '')
    .replace(/\s*```$/, '')
    .replace(/^`+\s*/, '')
    .replace(/\s*`+$/, '')
    .trim();
}

const LABELS_EXAMPLE = '[{"key":"FL-2","label":"direct","reason":"Tested a new model against the latency target","confidence":"high"}]';

/**
 * Checks issueLabelsJson: a JSON array with one entry per work item,
 * { key, label, reason, confidence }. Every key must be a child work item of
 * the epic; the epic itself is not labelled.
 *
 *   input:     the JSON text the agent sent (an array is accepted too)
 *   epicKey:   the epic the labels are for
 *   childKeys: the epic's child work item keys, in the order to keep
 *
 * Returns { ok: true, labels, unlabelled } or { ok: false, error }, where
 * error tells the agent exactly what to fix. Nothing is saved on an error.
 */
export function parseIssueLabels(input, { epicKey, childKeys = [] }) {
  if (input === undefined || input === null || (typeof input === 'string' && !input.trim())) {
    return { ok: false, error: `Nothing was saved: issueLabelsJson is empty. Send a JSON array with one entry per work item, like ${LABELS_EXAMPLE}.` };
  }

  let data = input;
  if (typeof input === 'string') {
    try {
      data = JSON.parse(stripCodeFence(input));
    } catch (err) {
      return { ok: false, error: `Nothing was saved: issueLabelsJson is not valid JSON (${err.message}). Send an array like ${LABELS_EXAMPLE}.` };
    }
  }
  if (data && !Array.isArray(data) && typeof data === 'object' && Array.isArray(data.labels)) data = data.labels;
  if (!Array.isArray(data)) {
    return { ok: false, error: `Nothing was saved: issueLabelsJson must be a JSON array, like ${LABELS_EXAMPLE}.` };
  }
  if (data.length > LIMITS.labels) {
    return { ok: false, error: `Nothing was saved: issueLabelsJson has ${data.length} entries, more than the ${LIMITS.labels} allowed.` };
  }

  const children = childKeys.map((key) => cleanKey(key));
  const allowed = new Set(children);
  const seen = new Set();
  const notChildren = [];
  const problems = [];
  const labels = [];

  data.forEach((entry, index) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      problems.push(`Entry ${index + 1} is not an object.`);
      return;
    }
    const key = cleanKey(entry.key);
    if (!isIssueKey(key)) {
      problems.push(`Entry ${index + 1} has no valid work item key.`);
      return;
    }
    if (seen.has(key)) {
      problems.push(`${key} is listed more than once.`);
      return;
    }
    seen.add(key);
    if (key === epicKey) {
      problems.push(`${key} is the epic itself: label only its child work items.`);
      return;
    }
    if (!allowed.has(key)) {
      notChildren.push(key);
      return;
    }

    const label = normaliseLabel(entry.label);
    const confidence = normaliseConfidence(entry.confidence);
    const reason = oneLine(entry.reason, LIMITS.reason);
    if (!label) problems.push(`${key}: label must be direct, indirect or none.`);
    if (!confidence) problems.push(`${key}: confidence must be high, medium or low.`);
    if (!reason) problems.push(`${key}: the reason is missing.`);
    if (label && confidence && reason) labels.push({ key, label, reason, confidence });
  });

  if (notChildren.length) {
    const which = notChildren.length === 1 ? 'is not a work item' : 'are not work items';
    problems.unshift(`${notChildren.join(', ')} ${which} of ${epicKey}. Its work items are: ${children.join(', ') || 'none'}.`);
  }
  if (problems.length) {
    const shown = problems.slice(0, 12).join(' ');
    const more = problems.length > 12 ? ` (and ${problems.length - 12} more problems)` : '';
    return { ok: false, error: `Nothing was saved. Fix these and try again: ${shown}${more}` };
  }

  const order = new Map(children.map((key, index) => [key, index]));
  labels.sort((a, b) => order.get(a.key) - order.get(b.key));
  return { ok: true, labels, unlabelled: children.filter((key) => !seen.has(key)) };
}

/**
 * How a test's result can be written after its name:
 *   with a separator: "Advance: met", "Uncertainty test - not met", "**Resolution:** unclear", "Advance (met)"
 *   without one, only the result words: "Advance not met; ..." (models sometimes drop the colon)
 * Yes and no only count after a separator, so prose such as "the uncertainty
 * was no longer..." is never read as a result.
 */
const TEST_PATTERN = new RegExp(
  String.raw`\b(advance|uncertainty|resolution)\b[*_]*(?:\s+test)?[*_]*` +
    String.raw`(?:\s*[:=\-–—(][*_]*\s*(not met|partly met|partially met|met|missed|unclear|yes|no)` +
    String.raw`|\s+(not met|partly met|partially met|met|missed|unclear))\b`,
  'gi'
);

/**
 * Reads the result of each test from the agent's testsSummary, which the
 * prompt asks for as one line per test, such as "Advance: met. ...".
 * Returns { advance, uncertainty, resolution }, each met, not met, unclear or
 * null when the summary doesn't say. The first mention of a test counts.
 */
export function parseTests(summary) {
  const tests = Object.fromEntries(TESTS.map((test) => [test.id, null]));
  if (typeof summary !== 'string') return tests;
  for (const match of summary.matchAll(TEST_PATTERN)) {
    const id = match[1].toLowerCase();
    if (tests[id]) continue;
    const word = (match[2] ?? match[3]).toLowerCase();
    tests[id] = ['met', 'yes'].includes(word) ? 'met' : ['not met', 'missed', 'no'].includes(word) ? 'not met' : 'unclear';
  }
  return tests;
}

/** The names of the tests that a summary gives no result for, such as ['Uncertainty']. */
export function missingTests(summary) {
  const tests = parseTests(summary);
  return TESTS.filter((test) => !tests[test.id]).map((test) => test.name);
}

/** Warnings as a list: one per line, bullets and numbering taken off, "none" dropped. */
export function splitWarnings(value) {
  const lines = Array.isArray(value) ? value : typeof value === 'string' ? value.split(/\r?\n/) : [];
  return lines
    .map((line) => (typeof line === 'string' ? line.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '') : ''))
    .map((line) => oneLine(line, LIMITS.warning))
    .filter((line) => line && !/^(none|no warnings|n\/a)\.?$/i.test(line))
    .slice(0, LIMITS.warnings);
}

/** How many work items got each label. */
export function labelCounts(issueLabels = []) {
  const counts = { direct: 0, indirect: 0, none: 0 };
  for (const item of issueLabels) if (item?.label in counts) counts[item.label] += 1;
  return counts;
}

/**
 * The record stored for an epic. The caller has already checked the inputs.
 *
 *   epic:       { key, summary, projectKey }
 *   assessment: matches, does not match or unclear
 *   labels:     from parseIssueLabels, with unlabelled
 *   savedBy:    { accountId } of the person in the chat. Only the account ID
 *               is stored, never a name: names are looked up when shown.
 *   savedAt:    an ISO date and time
 */
export function buildAssessmentRecord({ epic, assessment, testsSummary, warnings, labels = [], unlabelled = [], savedBy = {}, savedAt }) {
  const summary = cleanLines(testsSummary, LIMITS.testsSummary);
  return {
    version: 1,
    epicKey: epic.key,
    projectKey: epic.projectKey,
    epicSummary: epic.summary ?? '',
    assessment,
    tests: parseTests(summary),
    testsSummary: summary,
    warnings: splitWarnings(warnings),
    issueLabels: labels,
    unlabelled,
    savedBy: savedBy.accountId ?? null,
    savedAt,
  };
}

/* ------------------------------------------------------------------ */
/* Decisions                                                           */
/* ------------------------------------------------------------------ */

/**
 * Checks a decision sent from the page: { decision, reason }. A rejection
 * needs a short reason. Returns { ok: true, decision, reason } or { ok: false, error }.
 */
export function readDecision(input) {
  const word = plain(input?.decision);
  const decision = ['approve', 'approved'].includes(word) ? 'approved' : ['reject', 'rejected'].includes(word) ? 'rejected' : null;
  if (!decision) return { ok: false, error: 'The decision must be approve or reject.' };
  const reason = oneLine(input?.reason, LIMITS.decisionReason);
  if (decision === 'rejected' && !reason) return { ok: false, error: 'Give a short reason for rejecting the assessment.' };
  return { ok: true, decision, reason: decision === 'rejected' ? reason : '' };
}

/**
 * The decision record stored next to an assessment. assessmentSavedAt ties it
 * to the assessment it was made on: when the agent saves a new assessment the
 * old decision no longer applies (see currentDecision). Who decided is kept
 * as an account ID only, never a name.
 */
export function buildDecisionRecord({ epicKey, decision, reason = '', decidedBy = {}, decidedAt, assessmentSavedAt }) {
  return {
    version: 1,
    epicKey,
    decision,
    reason,
    decidedBy: decidedBy.accountId ?? null,
    decidedAt,
    assessmentSavedAt,
  };
}

/** The decision if it was made on this assessment, otherwise null. */
export function currentDecision(record, decision) {
  if (!record || !decision) return null;
  return decision.assessmentSavedAt === record.savedAt ? decision : null;
}

/* ------------------------------------------------------------------ */
/* What the agent and the page get back                                */
/* ------------------------------------------------------------------ */

/**
 * One saved assessment as get-saved-assessments returns it to the agent.
 * names: { [accountId]: current name } from liveNames. Records saved by
 * earlier versions of the app may hold a name, used if Jira gives none.
 */
export function assessmentForAgent(record, decision, names = {}) {
  const current = currentDecision(record, decision);
  return {
    epicKey: record.epicKey,
    epicSummary: record.epicSummary,
    assessment: record.assessment,
    tests: record.tests,
    testsSummary: record.testsSummary,
    warnings: record.warnings,
    savedBy: names[record.savedBy] ?? record.savedByName ?? 'unknown',
    savedAt: record.savedAt,
    labelCounts: labelCounts(record.issueLabels),
    issueLabels: record.issueLabels,
    unlabelled: record.unlabelled ?? [],
    decision: current
      ? {
          decision: current.decision,
          reason: current.reason || undefined,
          decidedBy: names[current.decidedBy] ?? current.decidedByName ?? 'unknown',
          decidedAt: current.decidedAt,
        }
      : 'No decision yet',
  };
}

/**
 * The rows of the Projects tab: each epic from buildProjectList with its work
 * items, its saved assessment (or null) and the decision on that assessment
 * (or null).
 *
 *   projects:  from buildProjectList
 *   children:  the epics' child issues (fields parent, summary, issuetype, status)
 *   records:   { [epicKey]: saved assessment }
 *   decisions: { [epicKey]: saved decision }
 */
export function buildOverviewRows({ projects = [], children = [], records = {}, decisions = {} }) {
  const childrenByEpic = new Map();
  for (const child of children) {
    const parentKey = child?.fields?.parent?.key;
    if (!parentKey) continue;
    if (!childrenByEpic.has(parentKey)) childrenByEpic.set(parentKey, []);
    childrenByEpic.get(parentKey).push(child);
  }

  return projects.map((project) => {
    const record = records[project.key] ?? null;
    const labelsByKey = new Map((record?.issueLabels ?? []).map((item) => [item.key, item]));
    const workItems = (childrenByEpic.get(project.key) ?? []).map((child) => {
      const label = labelsByKey.get(child.key);
      return {
        key: child.key,
        summary: child.fields?.summary ?? '',
        type: child.fields?.issuetype?.name ?? '',
        status: child.fields?.status?.name ?? '',
        label: label?.label ?? null,
        reason: label?.reason ?? null,
        confidence: label?.confidence ?? null,
      };
    });

    return {
      ...project,
      workItems,
      assessment: record
        ? {
            value: record.assessment,
            tests: record.tests,
            testsSummary: record.testsSummary,
            warnings: record.warnings ?? [],
            labelCounts: labelCounts(record.issueLabels),
            unlabelled: record.unlabelled ?? [],
            savedBy: record.savedBy,
            savedAt: record.savedAt,
          }
        : null,
      decision: currentDecision(record, decisions[project.key]),
    };
  });
}

/** { [epicKey]: value } from stored records. */
export function byEpicKey(values = []) {
  return Object.fromEntries(values.filter((value) => value?.epicKey).map((value) => [value.epicKey, value]));
}

/* ------------------------------------------------------------------ */
/* Export for scoring                                                  */
/* ------------------------------------------------------------------ */

/** Names the shape of the export, so the scoring script can tell it was given the right file. */
export const EXPORT_FORMAT = 'rd-claim-agent saved assessments, version 1';

/**
 * Every saved assessment in a Jira space as one plain object, for the
 * Settings tab's Show saved assessments button. A person copies the JSON
 * into a file and scores it on their own computer against an answer key
 * (scripts/eval.mjs), so no answer key ever goes near the site.
 *
 *   projectKey: the Jira space
 *   epics:      the epics the user can see, in key order, as Jira sent them
 *   records:    { [epicKey]: saved assessment }
 *   decisions:  { [epicKey]: saved decision }
 *   exportedAt: an ISO date and time
 *
 * Names and account ids are left out: the scoring needs none of them.
 */
export function buildAssessmentExport({ projectKey, epics = [], records = {}, decisions = {}, exportedAt }) {
  const saved = epics.filter((epic) => records[epic.key]);
  const assessments = saved.map((epic) => {
    const record = records[epic.key];
    const decision = currentDecision(record, decisions[epic.key]);
    return {
      epicKey: record.epicKey,
      epicSummary: record.epicSummary ?? epic.fields?.summary ?? '',
      assessment: record.assessment,
      tests: record.tests,
      testsSummary: record.testsSummary,
      warnings: record.warnings ?? [],
      issueLabels: (record.issueLabels ?? []).map(({ key, label, confidence, reason }) => ({ key, label, confidence, reason })),
      unlabelled: record.unlabelled ?? [],
      savedAt: record.savedAt,
      decision: decision ? decision.decision : 'No decision yet',
      ...(decision?.reason ? { decisionReason: decision.reason } : {}),
    };
  });
  return {
    format: EXPORT_FORMAT,
    projectKey,
    exportedAt,
    savedCount: assessments.length,
    labelCount: assessments.reduce((sum, item) => sum + item.issueLabels.length, 0),
    notAssessedYet: epics.filter((epic) => !records[epic.key]).map((epic) => epic.key),
    assessments,
  };
}
