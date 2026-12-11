/**
 * The settings on the R&D claim page's Settings tab, one set per Jira space:
 *
 *   periodStart, periodEnd  the claim period, usually the company's accounting
 *                           period, as YYYY-MM-DD
 *   defaultRate             the hourly staff cost in pounds used for everyone
 *   rates                   optional rates per person: [{ accountId, rate }]
 *   confluenceSpaceKey      the Confluence space the form draft page goes in
 *
 * Everything here is a pure function with no Forge imports, so the unit tests
 * can run it with plain Node (npm test). Saving and reading is in store.js.
 */
import { defaultClaimPeriod, isIsoDate, lastDayOfTwelveMonths, readPeriod } from './period.js';

/** Storage key for a Jira space's settings. A space key holds no colon, so keys never clash. */
export const settingsKey = (projectKey) => `settings:${projectKey}`;

/**
 * Limits that keep the settings sensible and small. The claim period is also
 * limited to 12 months, the longest accounting period for Corporation Tax.
 */
export const SETTINGS_LIMITS = {
  maxRate: 10_000, // pounds an hour
  maxPeople: 200, // rates per person
};

/**
 * Reads an hourly rate in pounds, such as 45, "45", "45.50" or "£45".
 * Returns the rate as a number, or null if it isn't a positive amount of
 * pounds and pence up to SETTINGS_LIMITS.maxRate.
 */
export function readRate(value) {
  let number = null;
  if (typeof value === 'number') {
    number = value;
  } else if (typeof value === 'string') {
    const text = value.trim().replace(/^£\s*/, '').replace(/,/g, '');
    if (/^\d+(\.\d{1,2})?$/.test(text)) number = Number(text);
  }
  if (!Number.isFinite(number) || number <= 0 || number > SETTINGS_LIMITS.maxRate) return null;
  return Math.round(number * 100) / 100;
}

/**
 * Reads a Confluence space key. Global spaces have keys of letters and
 * digits, such as FL (stored in capitals); personal spaces start with ~.
 * An empty value gives the fallback (the Jira space's key). Returns null for
 * anything else.
 */
export function readSpaceKey(value, fallback) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) return fallback;
  if (/^~[A-Za-z0-9:_-]{1,128}$/.test(text)) return text;
  if (/^[A-Za-z0-9]{1,255}$/.test(text)) return text.toUpperCase();
  return null;
}

/**
 * Checks what the Settings tab sends before it is saved.
 *
 *   input:      { periodStart, periodEnd, defaultRate, rates, confluenceSpaceKey }
 *   projectKey: the Jira space, used as the default Confluence space
 *
 * Returns { ok: true, settings } or { ok: false, errors }, where errors is a
 * list of sentences for the page to show. Nothing is saved on an error.
 */
export function readSettingsInput(input, { projectKey }) {
  const errors = [];

  const start = String(input?.periodStart ?? '').trim();
  const end = String(input?.periodEnd ?? '').trim();
  if (!isIsoDate(start)) errors.push('Choose the first day of the claim period.');
  if (!isIsoDate(end)) errors.push('Choose the last day of the claim period.');
  if (isIsoDate(start) && isIsoDate(end)) {
    if (end < start) {
      errors.push('The claim period must end on or after the day it starts.');
    } else if (end > lastDayOfTwelveMonths(start)) {
      errors.push('The claim period can be at most 12 months, the longest accounting period for Corporation Tax.');
    }
  }

  const defaultRate = readRate(input?.defaultRate);
  if (defaultRate === null) {
    errors.push(`Enter the default hourly rate in pounds: more than £0 and at most £${SETTINGS_LIMITS.maxRate.toLocaleString('en-GB')}.`);
  }

  // Rates per person: optional. Each person once, each rate a real amount.
  const list = Array.isArray(input?.rates) ? input.rates : [];
  const rates = [];
  const seen = new Set();
  if (list.length > SETTINGS_LIMITS.maxPeople) {
    errors.push(`At most ${SETTINGS_LIMITS.maxPeople} people can have their own rate.`);
  } else {
    list.forEach((entry, index) => {
      const accountId = typeof entry?.accountId === 'string' ? entry.accountId.trim() : '';
      const who = `Rate ${index + 1}`;
      if (!accountId) {
        errors.push(`${who} has no person.`);
        return;
      }
      if (seen.has(accountId)) {
        errors.push(`${who} is for a person who already has a rate. Give each person one rate.`);
        return;
      }
      seen.add(accountId);
      const rate = readRate(entry?.rate);
      if (rate === null) {
        errors.push(`${who} must be an hourly rate in pounds, more than £0.`);
        return;
      }
      rates.push({ accountId, rate });
    });
  }

  const confluenceSpaceKey = readSpaceKey(input?.confluenceSpaceKey, projectKey);
  if (!confluenceSpaceKey) errors.push('The Confluence space key can only hold letters and digits, such as FL.');

  if (errors.length) return { ok: false, errors };
  return { ok: true, settings: { periodStart: start, periodEnd: end, defaultRate, rates, confluenceSpaceKey } };
}

/** The record stored for a Jira space's settings. The caller has checked them with readSettingsInput. */
export function buildSettingsRecord({ projectKey, settings, savedBy = null, savedAt }) {
  return { version: 1, projectKey, ...settings, savedBy, savedAt };
}

/**
 * The settings the page and the actions work with: what was saved, with
 * defaults for anything missing. The claim period falls back to the last
 * full calendar year (periodSource says which), and the Confluence space to
 * the Jira space's key. defaultRate stays null until one is saved.
 */
export function effectiveSettings(saved, { projectKey, today = new Date() }) {
  const hasPeriod = Boolean(saved) && isIsoDate(saved.periodStart) && isIsoDate(saved.periodEnd);
  return {
    projectKey,
    saved: Boolean(saved),
    period: hasPeriod ? { start: saved.periodStart, end: saved.periodEnd } : defaultClaimPeriod(today),
    periodSource: hasPeriod ? 'saved' : 'default',
    defaultRate: readRate(saved?.defaultRate),
    rates: Array.isArray(saved?.rates) ? saved.rates.filter((entry) => entry?.accountId && readRate(entry.rate) !== null) : [],
    confluenceSpaceKey: readSpaceKey(saved?.confluenceSpaceKey, projectKey) || projectKey,
    savedBy: saved?.savedBy ?? null,
    savedAt: saved?.savedAt ?? null,
  };
}

/** Rates per person as { [accountId]: rate }, the form the cost rules take. */
export function ratesByPerson(rates = []) {
  return Object.fromEntries(rates.map((entry) => [entry.accountId, entry.rate]));
}

/** Where a period came from, in words the agent can repeat. */
export const PERIOD_SOURCES = {
  given: 'given in the request',
  saved: 'the claim period saved on the Settings tab of the R&D claim page',
  none: 'none: no dates were given and no claim period is saved, so hours cover all dates',
};

/**
 * The period an action uses: the dates given in the request if there are any,
 * otherwise the claim period saved on the Settings tab, otherwise none (all
 * dates). Returns { ok: true, start, end, source } or { ok: false, error }.
 *
 *   input: { periodStart, periodEnd } from the action's inputs
 *   saved: the stored settings record, or undefined
 */
export function choosePeriod(input, saved) {
  const given = readPeriod(input?.periodStart, input?.periodEnd, { required: false });
  if (!given.ok) return given;
  if (given.start) return { ...given, source: PERIOD_SOURCES.given };
  if (saved && isIsoDate(saved.periodStart) && isIsoDate(saved.periodEnd)) {
    return { ok: true, start: saved.periodStart, end: saved.periodEnd, source: PERIOD_SOURCES.saved };
  }
  return { ok: true, start: null, end: null, source: PERIOD_SOURCES.none };
}
