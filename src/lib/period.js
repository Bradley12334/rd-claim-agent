/**
 * Dates and hours for a period, such as a company's accounting period.
 *
 * Everything here is a pure function with no Forge imports, so the unit tests
 * in test/ can run it with plain Node (npm test).
 */

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * The claim period the R&D claim page shows until one is saved on its
 * Settings tab: the 12 months up to and including today (UTC), so hours
 * logged today show up at once. On 17 December 2026 that is 18 December 2025
 * to 17 December 2026. It is exactly 12 months long, so it can be saved as it
 * is: on 29 February 2028 it starts on 1 March 2027.
 */
export function defaultClaimPeriod(today = new Date()) {
  const end = today.toISOString().slice(0, 10);
  const [year, month, day] = end.split('-').map(Number);
  // The same day a year earlier (28 February for 29 February), then the day after it.
  const yearBefore = Date.UTC(year - 1, month - 1, month === 2 && day === 29 ? 28 : day);
  const start = new Date(yearBefore + 86_400_000).toISOString().slice(0, 10);
  return { start, end };
}

/**
 * The last day of a 12-month period that starts on a YYYY-MM-DD date: the day
 * before the same date a year later. 2025-01-01 gives 2025-12-31, and
 * 2024-02-29 gives 2025-02-28.
 */
export function lastDayOfTwelveMonths(start) {
  const [year, month, day] = start.split('-').map(Number);
  const nextYear = new Date(Date.UTC(year + 1, month - 1, day)); // 29 Feb rolls over to 1 Mar
  return new Date(nextYear.getTime() - 86_400_000).toISOString().slice(0, 10);
}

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
