import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  apiErrorSentence,
  draftSpaceError,
  draftWriteError,
  errorDetail,
  pageReadError,
  unexpectedErrorSentence,
} from '../src/lib/messages.js';

const HTML_PAGE = "<!DOCTYPE html><html><head><title>Oops, you've found a dead link.</title></head><body><h1>Error</h1></body></html>";

test('errorDetail keeps the messages of a Jira error answer', () => {
  const body = JSON.stringify({ errorMessages: ['Issue does not exist or you do not have permission to see it.'], errors: {} });
  assert.equal(errorDetail(body), 'Issue does not exist or you do not have permission to see it');
});

test('errorDetail joins Jira errors by field and leaves out repeats', () => {
  const body = JSON.stringify({ errorMessages: ['Bad request.'], errors: { jql: 'The value FX does not exist for the field project.', other: 'Bad request.' } });
  assert.equal(errorDetail(body), 'Bad request. The value FX does not exist for the field project');
});

test('errorDetail reads Confluence errors and a message field', () => {
  const confluence = JSON.stringify({ errors: [{ status: 400, code: 'INVALID_REQUEST', title: 'Title is required', detail: null }] });
  assert.equal(errorDetail(confluence), 'Title is required');
  assert.equal(errorDetail(JSON.stringify({ message: 'Rate limit exceeded' })), 'Rate limit exceeded');
});

test('errorDetail never keeps HTML, plain text or an empty body', () => {
  assert.equal(errorDetail(HTML_PAGE), '');
  assert.equal(errorDetail('Service Unavailable'), '');
  assert.equal(errorDetail(''), '');
  assert.equal(errorDetail(undefined), '');
  assert.equal(errorDetail('null'), '');
  assert.equal(errorDetail('"just a string"'), '');
});

test('errorDetail takes the tags out of a message and cuts long ones', () => {
  assert.equal(errorDetail(JSON.stringify({ message: '<b>Not</b> allowed' })), 'Not allowed');
  const long = errorDetail(JSON.stringify({ errorMessages: ['x'.repeat(500)] }));
  assert.equal(long.length, 200);
  assert.ok(long.endsWith('…'));
});

test('apiErrorSentence says what to do for each kind of failure', () => {
  assert.equal(
    apiErrorSentence({ what: 'Reading FL-1', status: 404 }),
    "Reading FL-1 failed: it wasn't found (status 404). The key may be wrong, it may have been deleted, or you may not be allowed to see it."
  );
  assert.match(apiErrorSentence({ what: 'Searching Jira', status: 403 }), /^Searching Jira failed: permission was refused \(status 403\)\. .*click Allow access if it asks\.$/);
  assert.match(apiErrorSentence({ what: 'Searching Jira', status: 401 }), /status 401/);
  assert.equal(apiErrorSentence({ what: 'Searching Jira', status: 429 }), 'Searching Jira failed: the site is busy (status 429). Wait a minute, then try again.');
  assert.equal(
    apiErrorSentence({ what: 'Searching Jira', status: 503, detail: 'ignored' }),
    'Searching Jira failed: the site had a problem (status 503). Try again in a few minutes.'
  );
});

test('apiErrorSentence passes on what Jira said for other failures', () => {
  assert.equal(
    apiErrorSentence({ what: 'Searching Jira', status: 400, detail: 'The value FX does not exist for the field project.' }),
    'Searching Jira failed (status 400). Jira or Confluence said: The value FX does not exist for the field project.'
  );
  assert.equal(apiErrorSentence({ what: 'Searching Jira', status: 400 }), 'Searching Jira failed (status 400).');
  assert.equal(apiErrorSentence({ status: 409 }), 'A call to Jira or Confluence failed (status 409).');
});

test('unexpectedErrorSentence is one plain line', () => {
  assert.equal(unexpectedErrorSentence('Storage limit reached.'), 'Something went wrong in the app (Storage limit reached). Try again in a minute.');
  assert.equal(unexpectedErrorSentence(''), 'Something went wrong in the app. Try again in a minute.');
  assert.equal(unexpectedErrorSentence('line one\n  line two'), 'Something went wrong in the app (line one line two). Try again in a minute.');
});

test('pageReadError explains a deleted or private page', () => {
  assert.match(pageReadError({ status: 404, sentence: 'general' }), /^The page wasn't found \(status 404\): it may have been deleted or moved/);
  assert.match(pageReadError({ status: 403, sentence: 'general' }), /^You aren't allowed to read the page, or the app needs your permission again \(status 403\)/);
  assert.equal(pageReadError({ status: 500, sentence: 'general' }), 'general');
  assert.equal(pageReadError({}), "The page couldn't be read.");
});

test('draftSpaceError says the draft needs Confluence and the space', () => {
  const text = draftSpaceError({ spaceKey: 'FL', status: 404, sentence: 'general' });
  assert.match(text, /^Nothing was written: the app couldn't reach Confluence space FL \(status 404\)\./);
  assert.match(text, /needs Confluence on this site, with a space whose key is FL/);
  assert.match(text, /Settings tab\.$/);
  assert.equal(draftSpaceError({ spaceKey: 'FL', status: 500, sentence: 'Busy.' }), 'Nothing was written. Busy.');
});

test('draftWriteError says who can let you add the page', () => {
  assert.match(draftWriteError({ spaceKey: 'FL', status: 403, sentence: 'general' }), /^Nothing was written: Confluence didn't let you add the draft page to space FL \(status 403\)\./);
  assert.equal(draftWriteError({ spaceKey: 'FL', status: 400, sentence: 'Bad.' }), 'The draft could not be made. Bad.');
});
