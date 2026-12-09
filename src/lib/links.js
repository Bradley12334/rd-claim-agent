/**
 * Finding Confluence pages among a Jira work item's links.
 * Pure functions with no Forge imports, so they can be unit tested.
 *
 * Jira keeps links to pages outside Jira as "remote links". Each has
 * object.url and object.title, and links made by Confluence itself also have
 * application.type "com.atlassian.confluence" and a globalId holding the page id.
 */

/**
 * Reads a Confluence page id from a page address. Handles the usual forms:
 *   https://site.atlassian.net/wiki/spaces/FL/pages/123456/Page+title
 *   https://site.atlassian.net/wiki/pages/viewpage.action?pageId=123456
 * Returns the id as a string, or null.
 */
export function pageIdFromUrl(url) {
  const text = String(url ?? '');
  const match = text.match(/\/pages\/(\d+)(?=[/?#]|$)/) ?? text.match(/[?&]pageId=(\d+)/);
  return match ? match[1] : null;
}

/** Reads the page id from a globalId such as "appId=abc&pageId=123456". */
export function pageIdFromGlobalId(globalId) {
  const match = String(globalId ?? '').match(/(?:^|&)pageId=(\d+)/);
  return match ? match[1] : null;
}

/**
 * Picks the Confluence pages out of a work item's remote links.
 * Returns [{ pageId, title, url }], one entry per page.
 */
export function confluencePagesFromRemoteLinks(remoteLinks) {
  const pages = [];
  for (const link of Array.isArray(remoteLinks) ? remoteLinks : []) {
    const url = String(link?.object?.url ?? '');
    const isConfluence = link?.application?.type === 'com.atlassian.confluence' || /\/wiki\//.test(url);
    const pageId = pageIdFromUrl(url) ?? pageIdFromGlobalId(link?.globalId);
    if (!isConfluence || !pageId || pages.some((page) => page.pageId === pageId)) continue;
    pages.push({ pageId, title: String(link?.object?.title ?? '').trim() || `Confluence page ${pageId}`, url });
  }
  return pages;
}
