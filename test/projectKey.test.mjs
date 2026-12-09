// Unit tests for src/lib/projectKey.js. Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chooseProjectKey, cleanKey, isIssueKey, isProjectKey, projectKeyFromContext } from '../src/lib/projectKey.js';

test('projectKeyFromContext prefers the project key Rovo sends', () => {
  const found = projectKeyFromContext({ jira: { projectKey: 'FL', issueKey: 'XY-3' } });
  assert.deepEqual(found, { key: 'FL', source: 'read from the page context' });
});

test('projectKeyFromContext falls back to the issue key, then the page address', () => {
  assert.equal(projectKeyFromContext({ jira: { issueKey: 'FL-12' } }).key, 'FL');
  assert.match(projectKeyFromContext({ jira: { issueKey: 'FL-12' } }).source, /issue FL-12/);
  const fromUrl = projectKeyFromContext({ jira: { url: 'https://x.atlassian.net/jira/software/projects/FL/boards/179' } });
  assert.deepEqual(fromUrl, { key: 'FL', source: 'read from the page address in the context' });
  assert.equal(projectKeyFromContext({ jira: { url: 'https://x.atlassian.net/jira/software/projects/FL' } }).key, 'FL');
});

test('projectKeyFromContext returns null when the context has no key', () => {
  assert.equal(projectKeyFromContext({}), null);
  assert.equal(projectKeyFromContext(undefined), null);
  assert.equal(projectKeyFromContext({ jira: { url: 'https://x.atlassian.net/jira/your-work' } }), null);
  assert.equal(projectKeyFromContext({ jira: { issueKey: 'not a key' } }), null);
});

test('chooseProjectKey uses a typed key first, then the context', () => {
  assert.deepEqual(chooseProjectKey(' fl ', { jira: { projectKey: 'XY' } }), { key: 'FL', source: 'given in the request' });
  assert.equal(chooseProjectKey('', { jira: { projectKey: 'XY' } }).key, 'XY');
  assert.equal(chooseProjectKey(undefined, {}), null);
});

test('key checks', () => {
  assert.equal(cleanKey(' fl-1 '), 'FL-1');
  assert.equal(cleanKey(42), '');
  assert.equal(isProjectKey('FL'), true);
  assert.equal(isProjectKey('RD_2025'), true);
  assert.equal(isProjectKey('FL-1'), false);
  assert.equal(isProjectKey('1FL'), false);
  assert.equal(isIssueKey('FL-1'), true);
  assert.equal(isIssueKey('FL'), false);
  assert.equal(isIssueKey('FL-'), false);
});
