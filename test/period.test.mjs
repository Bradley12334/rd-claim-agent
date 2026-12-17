// Unit tests for src/lib/period.js. Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hoursInPeriod, isIsoDate, readPeriod, roundHours, worklogDate } from '../src/lib/period.js';

const log = (started, hours) => ({ started, timeSpentSeconds: hours * 3600 });

test('isIsoDate accepts real dates only', () => {
  assert.equal(isIsoDate('2025-01-01'), true);
  assert.equal(isIsoDate('2024-02-29'), true);
  assert.equal(isIsoDate('2025-02-29'), false);
  assert.equal(isIsoDate('2025-02-30'), false);
  assert.equal(isIsoDate('2025-1-1'), false);
  assert.equal(isIsoDate('1 January 2025'), false);
  assert.equal(isIsoDate(undefined), false);
});

test('readPeriod checks both dates and their order', () => {
  assert.deepEqual(readPeriod('2025-01-01', '2025-12-31'), { ok: true, start: '2025-01-01', end: '2025-12-31' });
  assert.deepEqual(readPeriod(' 2025-01-01 ', '2025-01-01'), { ok: true, start: '2025-01-01', end: '2025-01-01' });
  assert.equal(readPeriod('', '2025-12-31').ok, false);
  assert.equal(readPeriod(undefined, undefined).ok, false);
  assert.match(readPeriod('2025-13-01', '2025-12-31').error, /period start/);
  assert.match(readPeriod('2025-01-01', '31/12/2025').error, /period end/);
  assert.match(readPeriod('2025-12-31', '2025-01-01').error, /before it starts/);
});

test('readPeriod can allow a missing period', () => {
  assert.deepEqual(readPeriod('', '', { required: false }), { ok: true, start: null, end: null });
  assert.equal(readPeriod('2025-01-01', '', { required: false }).ok, false);
});

test('worklogDate reads the day from Jira\'s started value', () => {
  assert.equal(worklogDate({ started: '2025-03-10T09:00:00.000+0000' }), '2025-03-10');
  assert.equal(worklogDate({ started: '2025-03-10T10:00:00.000+0100' }), '2025-03-10');
  assert.equal(worklogDate({}), null);
  assert.equal(worklogDate(null), null);
});

test('hoursInPeriod counts worklogs on the first and last day, and none outside', () => {
  const worklogs = [
    log('2024-12-31T09:00:00.000+0000', 3), // the day before: out
    log('2025-01-01T09:00:00.000+0000', 8), // first day: in
    log('2025-06-15T09:00:00.000+0100', 5), // middle: in
    log('2025-12-31T23:30:00.000+0000', 2), // last day, late: in
    log('2026-01-01T00:15:00.000+0000', 4), // the day after: out
  ];
  assert.equal(hoursInPeriod(worklogs, '2025-01-01', '2025-12-31'), 15);
});

test('hoursInPeriod leaves out hours before the period (8 hours in November 2024)', () => {
  const worklogs = [log('2024-11-18T09:00:00.000+0000', 8), log('2025-01-08T09:00:00.000+0000', 12)];
  assert.equal(hoursInPeriod(worklogs, '2025-01-01', '2025-12-31'), 12);
});

test('hoursInPeriod with no period adds up every worklog', () => {
  const worklogs = [log('2024-11-18T09:00:00.000+0000', 8), log('2026-01-12T09:00:00.000+0000', 6)];
  assert.equal(hoursInPeriod(worklogs), 14);
  assert.equal(hoursInPeriod([], '2025-01-01', '2025-12-31'), 0);
  assert.equal(hoursInPeriod(undefined), 0);
});

test('hoursInPeriod rounds to two decimal places and skips worklogs without a date', () => {
  const worklogs = [{ started: '2025-05-01T09:00:00.000+0000', timeSpentSeconds: 1200 }, { timeSpentSeconds: 3600 }];
  assert.equal(hoursInPeriod(worklogs, '2025-01-01', '2025-12-31'), 0.33);
  assert.equal(roundHours(1 / 3 + 1 / 3 + 1 / 3), 1);
});

test('defaultClaimPeriod is the 12 months up to and including today', async () => {
  const { defaultClaimPeriod, lastDayOfTwelveMonths } = await import('../src/lib/period.js');
  assert.deepEqual(defaultClaimPeriod(new Date('2026-12-17T18:40:00Z')), { start: '2025-12-18', end: '2026-12-17' });
  assert.deepEqual(defaultClaimPeriod(new Date('2027-01-01T00:00:00Z')), { start: '2026-01-02', end: '2027-01-01' });
  assert.deepEqual(defaultClaimPeriod(new Date('2026-12-31T23:59:59Z')), { start: '2026-01-01', end: '2026-12-31' });
  assert.deepEqual(defaultClaimPeriod(new Date('2028-02-29T12:00:00Z')), { start: '2027-03-01', end: '2028-02-29' });
  assert.deepEqual(defaultClaimPeriod(new Date('2027-03-01T12:00:00Z')), { start: '2026-03-02', end: '2027-03-01' });
  // Always exactly 12 months, so the Settings tab accepts it as it is.
  for (const day of ['2026-12-17', '2027-01-01', '2028-02-29', '2028-03-01', '2027-02-28', '2026-06-30']) {
    const { start, end } = defaultClaimPeriod(new Date(`${day}T12:00:00Z`));
    assert.equal(lastDayOfTwelveMonths(start), end, day);
  }
  assert.equal(lastDayOfTwelveMonths('2025-01-01'), '2025-12-31');
  assert.equal(lastDayOfTwelveMonths('2024-04-06'), '2025-04-05');
  assert.equal(lastDayOfTwelveMonths('2024-02-29'), '2025-02-28');
  assert.equal(lastDayOfTwelveMonths('2023-03-01'), '2024-02-29');
});
