// Unit tests for src/lib/links.js. Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { confluencePagesFromRemoteLinks, pageIdFromGlobalId, pageIdFromUrl } from '../src/lib/links.js';

test('pageIdFromUrl reads the usual Confluence page addresses', () => {
  assert.equal(pageIdFromUrl('https://x.atlassian.net/wiki/spaces/FL/pages/123456/Design+real+time'), '123456');
  assert.equal(pageIdFromUrl('https://x.atlassian.net/wiki/spaces/FL/pages/123456'), '123456');
  assert.equal(pageIdFromUrl('https://x.atlassian.net/wiki/pages/viewpage.action?pageId=987'), '987');
  assert.equal(pageIdFromUrl('https://x.atlassian.net/wiki/x/AbCd'), null);
  assert.equal(pageIdFromUrl(undefined), null);
});

test('pageIdFromGlobalId reads Confluence application links', () => {
  assert.equal(pageIdFromGlobalId('appId=1a2b&pageId=4242'), '4242');
  assert.equal(pageIdFromGlobalId('fernhill-seed:confluence-page:4242'), null);
});

test('confluencePagesFromRemoteLinks keeps Confluence pages only, once each', () => {
  const links = [
    { globalId: 'fernhill-seed:confluence-page:111', relationship: 'Confluence page', object: { url: 'https://x.atlassian.net/wiki/spaces/FL/pages/111/Design', title: 'Design: categorisation' } },
    { object: { url: 'https://github.com/fernhill/categoriser', title: 'Code' } },
    { object: { url: 'https://x.atlassian.net/wiki/spaces/FL/pages/111', title: 'Same page again' } },
    { globalId: 'appId=abc&pageId=222', application: { type: 'com.atlassian.confluence', name: 'Confluence' }, object: { url: 'https://x.atlassian.net/wiki/x/Zz', title: 'Linked from Confluence' } },
    { object: { url: 'https://x.atlassian.net/wiki/spaces/FL/overview', title: 'Space home' } },
  ];
  assert.deepEqual(confluencePagesFromRemoteLinks(links), [
    { pageId: '111', title: 'Design: categorisation', url: 'https://x.atlassian.net/wiki/spaces/FL/pages/111/Design' },
    { pageId: '222', title: 'Linked from Confluence', url: 'https://x.atlassian.net/wiki/x/Zz' },
  ]);
});

test('confluencePagesFromRemoteLinks copes with no links', () => {
  assert.deepEqual(confluencePagesFromRemoteLinks([]), []);
  assert.deepEqual(confluencePagesFromRemoteLinks(undefined), []);
  assert.deepEqual(confluencePagesFromRemoteLinks({ error: 'not a list' }), []);
});
