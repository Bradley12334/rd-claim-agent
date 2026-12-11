/**
 * Dates and hours for a period, such as a company's accounting period.
 *
 * Everything here is a pure function with no Forge imports, so the unit tests
 * in test/ can run it with plain Node (npm test).
 */

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * The claim period the R&D claim page uses until a setting for it is added:
 * 1 January to 31 December 2025, the demo company's accounting period.
 */
export const DEFAULT_CLAIM_PERIOD = Object.freeze({ start: '2025-01-01', end: '2025-12-31' });

/** True for a real calendar date written as YYYY-MM-DD, such as 2025-02-28 (but not 2025-02-30). */
export function isIsoDate(value) {
  const match = DATE_PATTERN.exec(String(value ?? '').trim());
  if (!match) return false;
  const [year, month, day] = match.slice(1).map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/**
 * Checks a period given as two YYYY-MM-DD strings, as the agent passes them.
 *
 * Returns { ok: true, start, end } or { ok: false, error }, where error is a
 * sentence the agent can pass on to the user. With required: false, a period
 * with both dates missing is allowed and comes back as start and end null.
 */
export function readPeriod(start, end, { required = true } = {}) {
  const first = String(start ?? '').trim();
  const last = String(end ?? '').trim();

  if (!first && !last && !required) return { ok: true, start: null, end: null };
  if (!first || !last) {
    return { ok: false, error: 'Ask the user for the first and the last day of the period, then pass both as YYYY-MM-DD.' };
  }
  if (!isIsoDate(first)) return { ok: false, error: `The period start "${first}" is not a date written as YYYY-MM-DD.` };
  if (!isIsoDate(last)) return { ok: false, error: `The period end "${last}" is not a date written as YYYY-MM-DD.` };
  // YYYY-MM-DD strings sort in date order, so a plain comparison works.
  if (last < first) return { ok: false, error: `The period ends (${last}) before it starts (${first}).` };
  return { ok: true, start: first, end: last };
}

/**
 * The calendar day a Jira worklog starts on, read from its "started" value.
 * For example "2025-03-10T09:00:00.000+0000" gives "2025-03-10".
 * Jira writes the time in the time zone of the person asking, so the day is
 * the day as that person would see it. Returns null if there is no date.
 */
export function worklogDate(worklog) {
  const day = String(worklog?.started ?? '').slice(0, 10);
  return DATE_PATTERN.test(day) ? day : null;
}

/**
 * Adds up the hours of the worklogs that start on a day inside the period,
 * including the first and the last day. With start and end null it adds up
 * every worklog. Jira gives each worklog's time in seconds (timeSpentSeconds).
 */
export function hoursInPeriod(worklogs = [], start = null, end = null) {
  let seconds = 0;
  for (const worklog of worklogs ?? []) {
    const day = worklogDate(worklog);
    if (!day) continue;
    if (start && day < start) continue;
    if (end && day > end) continue;
    seconds += Number(worklog.timeSpentSeconds) || 0;
  }
  return roundHours(seconds / 3600);
}

/** Rounds hours to two decimal places, so 1/3 hour shows as 0.33. */
export function roundHours(hours) {
  return Math.round(hours * 100) / 100;
}
