/**
 * Writing the form draft page in Confluence (REST API v2), as the person who
 * pressed Create form draft on the Costs tab, so Confluence only lets them
 * write where they may add pages, and the page history shows them as its
 * author.
 *
 * Evening 1's "Test Confluence write" button showed that a page can be created
 * this way from the Jira app. That button is gone; the createFormDraft
 * resolver (src/index.js) uses these.
 */
import api, { route } from '@forge/api';
import { readJson } from './atlassian.js';

const JSON_HEADERS = { Accept: 'application/json' };

/** The site address from Confluence's _links.base, such as https://example.atlassian.net/wiki. */
export function siteFromWikiBase(base) {
  const text = String(base ?? '').trim().replace(/\/+$/, '');
  if (!/^https:\/\/[^/]+/.test(text)) return '';
  return text.replace(/\/wiki$/, '');
}

/**
 * A Confluence space by key (GET /wiki/api/v2/spaces?keys=), as
 * { id, key, name, siteBase }, or null when the person can't see one.
 */
export async function findSpace(spaceKey) {
  const res = await api.asUser().requestConfluence(route`/wiki/api/v2/spaces?keys=${spaceKey}&limit=5`, { headers: JSON_HEADERS });
  const body = await readJson(res, `Finding Confluence space ${spaceKey}`);
  const space = (body?.results ?? []).find((item) => String(item?.key ?? '').toUpperCase() === spaceKey.toUpperCase());
  if (!space) return null;
  return { id: String(space.id), key: space.key, name: space.name ?? '', siteBase: siteFromWikiBase(body?._links?.base) };
}

/**
 * The current page with exactly this title in a space, as { id, version },
 * or null (GET /wiki/api/v2/pages?space-id=&title=).
 */
export async function findPageByTitle(spaceId, title) {
  const res = await api
    .asUser()
    .requestConfluence(route`/wiki/api/v2/pages?space-id=${spaceId}&title=${title}&status=current&limit=5`, { headers: JSON_HEADERS });
  const body = await readJson(res, `Looking for the page "${title}"`);
  const page = (body?.results ?? []).find((item) => item?.title === title);
  if (!page) return null;
  let version = Number(page?.version?.number);
  if (!Number.isFinite(version)) {
    const full = await readJson(
      await api.asUser().requestConfluence(route`/wiki/api/v2/pages/${page.id}`, { headers: JSON_HEADERS }),
      `Reading the page "${title}"`
    );
    version = Number(full?.version?.number) || 1;
  }
  return { id: String(page.id), version };
}

/** Creates a page at the top level of a space, with a body in storage format (POST /wiki/api/v2/pages). */
export async function createPage({ spaceId, title, storage }) {
  const res = await api.asUser().requestConfluence(route`/wiki/api/v2/pages`, {
    method: 'POST',
    headers: { ...JSON_HEADERS, 'Content-Type': 'application/json' },
    body: JSON.stringify({ spaceId, status: 'current', title, body: { representation: 'storage', value: storage } }),
  });
  return pageResult(await readJson(res, `Creating the page "${title}"`));
}

/** Saves a new version of a page with a new body (PUT /wiki/api/v2/pages/{id}). version is the new version number. */
export async function updatePage({ pageId, title, storage, version }) {
  const res = await api.asUser().requestConfluence(route`/wiki/api/v2/pages/${pageId}`, {
    method: 'PUT',
    headers: { ...JSON_HEADERS, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      id: pageId,
      status: 'current',
      title,
      body: { representation: 'storage', value: storage },
      version: { number: version, message: 'Made again with the Create form draft button' },
    }),
  });
  return pageResult(await readJson(res, `Updating the page "${title}"`));
}

/** What the caller needs from a page answer: id, version and the parts of its address. */
function pageResult(page) {
  return {
    id: String(page?.id ?? ''),
    version: Number(page?.version?.number) || null,
    webui: page?._links?.webui ?? '',
    base: page?._links?.base ?? '',
  };
}
