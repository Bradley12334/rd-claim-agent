/**
 * Creating a page in Confluence from the Jira app (Confluence REST API v2).
 *
 * This is the code behind evening 1's "Test Confluence write" button, kept
 * for evening 7, when the app writes the claim notes page for the team. The
 * button itself is gone from the R&D claim page, and nothing calls this yet.
 */
import api, { route } from '@forge/api';

/**
 * Creates a page in a Confluence space. If a page with the same title
 * already exists, retries once with the time added to the title.
 *
 *   mode:     'asUser' (the default, the safer choice) or 'asApp'
 *   spaceKey: the Confluence space key, such as FL
 *   title:    the page title
 *   storage:  the page body in Confluence storage format (XHTML)
 *
 * Returns { ok: true, mode, page: { id, title, url } } or
 * { ok: false, mode, step, status, error }. NeedsAuthenticationError is
 * thrown, so the caller can let Forge ask the user to allow access.
 */
export async function createConfluencePage({ mode = 'asUser', spaceKey, title, storage }) {
  const client = mode === 'asApp' ? api.asApp() : api.asUser();

  // Step 1: the v2 pages API needs the space's numeric id, so find it by key.
  const spaceRes = await client.requestConfluence(route`/wiki/api/v2/spaces?keys=${spaceKey}`, {
    headers: { Accept: 'application/json' },
  });
  if (!spaceRes.ok) {
    return { mode, ok: false, step: 'find space', status: spaceRes.status, error: await safeText(spaceRes) };
  }
  const space = (await spaceRes.json())?.results?.[0];
  if (!space) {
    return { mode, ok: false, step: 'find space', status: 404, error: `No Confluence space with key ${spaceKey} is visible.` };
  }

  // Step 2: create the page. Confluence refuses a duplicate title in a
  // space, so on that error add the time and retry once.
  let res = await postPage(client, space.id, title, storage);
  if (!res.ok && res.status === 400) {
    const firstError = await safeText(res);
    if (!/already exists/i.test(firstError)) {
      return { mode, ok: false, step: 'create page', status: 400, error: firstError };
    }
    res = await postPage(client, space.id, `${title} ${new Date().toISOString().slice(11, 19)}`, storage);
  }
  if (!res.ok) {
    return { mode, ok: false, step: 'create page', status: res.status, error: await safeText(res) };
  }

  const page = await res.json();
  return {
    mode,
    ok: true,
    page: {
      id: page.id,
      title: page.title,
      // _links.base is the site's /wiki URL and _links.webui the page path.
      url: page?._links?.base && page?._links?.webui ? `${page._links.base}${page._links.webui}` : null,
    },
  };
}

/** Sends the create-page request (storage format body). */
function postPage(client, spaceId, title, storage) {
  return client.requestConfluence(route`/wiki/api/v2/pages`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ spaceId, status: 'current', title, body: { representation: 'storage', value: storage } }),
  });
}

/** Reads a response body as text without throwing, trimmed for display. */
async function safeText(res) {
  try {
    return (await res.text()).slice(0, 600);
  } catch {
    return '(no response body)';
  }
}
