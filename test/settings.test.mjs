// Unit tests for src/lib/settings.js, the Settings tab's values. Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  PERIOD_SOURCES,
  buildSettingsRecord,
  choosePeriod,
  effectiveSettings,
  ratesByPerson,
  readRate,
  readSettingsInput,
  readSpaceKey,
  settingsKey,
} from '../src/lib/settings.js';

const good = { periodStart: '2025-01-01', periodEnd: '2025-12-31', defaultRate: '45', rates: [], confluenceSpaceKey: '' };

test('readRate takes pounds and pence', () => {
  assert.equal(readRate(45), 45);
  assert.equal(readRate('45'), 45);
  assert.equal(readRate(' £45.50 '), 45.5);
  assert.equal(readRate('1,250'), 1250);
  assert.equal(readRate('0'), null);
  assert.equal(readRate(-3), null);
  assert.equal(readRate('45.555'), null);
  assert.equal(readRate('forty'), null);
  assert.equal(readRate('10001'), null);
  assert.equal(readRate(undefined), null);
});

test('readSpaceKey falls back to the Jira space and keeps personal spaces', () => {
  assert.equal(readSpaceKey('', 'FL'), 'FL');
  assert.equal(readSpaceKey(' fl ', 'XX'), 'FL');
  assert.equal(readSpaceKey('~5f1c2a', 'FL'), '~5f1c2a');
  assert.equal(readSpaceKey('F L', 'FL'), null);
  assert.equal(readSpaceKey('FL-1', 'FL'), null);
});

test('readSettingsInput accepts good settings', () => {
  const result = readSettingsInput({ ...good, rates: [{ accountId: 'acc-b', rate: '60' }] }, { projectKey: 'FL' });
  assert.deepEqual(result, {
    ok: true,
    settings: { periodStart: '2025-01-01', periodEnd: '2025-12-31', defaultRate: 45, rates: [{ accountId: 'acc-b', rate: 60 }], confluenceSpaceKey: 'FL' },
  });
  // A leap year is still 12 months.
  assert.equal(readSettingsInput({ ...good, periodStart: '2024-01-01', periodEnd: '2024-12-31' }, { projectKey: 'FL' }).ok, true);
});

test('readSettingsInput lists every problem', () => {
  const result = readSettingsInput(
    {
      periodStart: '',
      periodEnd: '2025-13-01',
      defaultRate: 'abc',
      rates: [{ accountId: 'a', rate: '50' }, { accountId: 'a', rate: '55' }, { accountId: '', rate: '1' }, { accountId: 'b', rate: '0' }],
      confluenceSpaceKey: 'F L',
    },
    { projectKey: 'FL' }
  );
  assert.equal(result.ok, false);
  assert.deepEqual(result.errors, [
    'Choose the first day of the claim period.',
    'Choose the last day of the claim period.',
    'Enter the default hourly rate in pounds: more than £0 and at most £10,000.',
    'Rate 2 is for a person who already has a rate. Give each person one rate.',
    'Rate 3 has no person.',
    'Rate 4 must be an hourly rate in pounds, more than £0.',
    'The Confluence space key can only hold letters and digits, such as FL.',
  ]);
  assert.match(readSettingsInput({ ...good, periodEnd: '2024-12-31' }, { projectKey: 'FL' }).errors[0], /end on or after/);
  assert.match(readSettingsInput({ ...good, periodEnd: '2026-01-01' }, { projectKey: 'FL' }).errors[0], /at most 12 months/);
});

test('effectiveSettings fills in defaults', () => {
  const today = new Date('2026-12-11T10:00:00Z');
  const none = effectiveSettings(undefined, { projectKey: 'FL', today });
  assert.deepEqual(none, {
    projectKey: 'FL',
    saved: false,
    period: { start: '2025-01-01', end: '2025-12-31' },
    periodSource: 'default',
    defaultRate: null,
    rates: [],
    confluenceSpaceKey: 'FL',
    savedBy: null,
    savedAt: null,
  });
  const record = buildSettingsRecord({
    projectKey: 'FL',
    settings: { periodStart: '2024-04-01', periodEnd: '2025-03-31', defaultRate: 52.5, rates: [{ accountId: 'a', rate: 70 }], confluenceSpaceKey: 'RD' },
    savedBy: 'acc-tester',
    savedAt: '2026-12-11T10:00:00.000Z',
  });
  assert.equal(record.version, 1);
  const saved = effectiveSettings(record, { projectKey: 'FL', today });
  assert.deepEqual(saved.period, { start: '2024-04-01', end: '2025-03-31' });
  assert.equal(saved.periodSource, 'saved');
  assert.equal(saved.defaultRate, 52.5);
  assert.equal(saved.confluenceSpaceKey, 'RD');
  assert.equal(saved.savedBy, 'acc-tester');
  assert.deepEqual(ratesByPerson(saved.rates), { a: 70 });
  assert.equal(settingsKey('FL'), 'settings:FL');
});

test('choosePeriod: dates in the request, then the saved period, then all dates', () => {
  const saved = { periodStart: '2025-01-01', periodEnd: '2025-12-31' };
  assert.deepEqual(choosePeriod({ periodStart: '2024-01-01', periodEnd: '2024-12-31' }, saved), {
    ok: true,
    start: '2024-01-01',
    end: '2024-12-31',
    source: PERIOD_SOURCES.given,
  });
  assert.deepEqual(choosePeriod({}, saved), { ok: true, start: '2025-01-01', end: '2025-12-31', source: PERIOD_SOURCES.saved });
  assert.deepEqual(choosePeriod({}, undefined), { ok: true, start: null, end: null, source: PERIOD_SOURCES.none });
  assert.equal(choosePeriod({ periodStart: '2025-01-01' }, saved).ok, false);
});
