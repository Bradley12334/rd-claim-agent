/**
 * Backend code for the R&D Claim Agent Forge app.
 *
 * What lives here:
 *   1. ping: a Rovo action the agent calls to show which Jira space it can see.
 *   2. listClaimProjects and getProjectEvidence: the Rovo actions that read the
 *      team's records. Their code is in actions.js; they are re-exported here
 *      because the manifest points every handler at this file.
 *   3. handler: the resolver behind the "R&D claim" project page, with
 *      checkAccess (run when the page opens) and testConfluenceWrite (the
 *      "Test Confluence write" button, test code from evening 1).
 */
import Resolver from '@forge/resolver';
import api, { route, NeedsAuthenticationError } from '@forge/api';
import { projectKeyFromContext } from './lib/projectKey.js';

export { listClaimProjects, getProjectEvidence } from './actions.js';

/* ------------------------------------------------------------------ */
/* 1. Rovo action: ping                                                */
/* ------------------------------------------------------------------ */

/**
 * Forge calls this when the agent runs the "ping" action.
 *
 * payload holds the action inputs (here, an optional projectKey the user typed)
 * plus payload.context, which Rovo fills in when the chat was opened from a
 * Jira page. On an issue it includes context.jira.projectKey and issueKey.
 *
 * Whatever we return (a string or an object) goes back to the agent, which
 * turns it into a chat reply.
 */
export async function ping(payload) {
  const context = payload?.context ?? {};

  // Log what Rovo actually sent, so `forge logs` shows it if the test fails.
  console.log('ping: context keys =', JSON.stringify(Object.keys(context)));
  console.log('ping: context.jira =', JSON.stringify(context.jira ?? {}));

  // Best source: the page the user is on (project key, issue key or page address).
  const found = projectKeyFromContext(context);
  if (found) {
    return `Project key: ${found.key} (${found.source}).`;
  }

  // Last resort: a key the user typed, which the agent passes as an input.
  const typed = typeof payload?.projectKey === 'string' ? payload.projectKey.trim().toUpperCase() : '';
  if (typed) {
    return `No project key in the page context. Using the key you typed: ${typed}.`;
  }

  return 'No Jira project key found. The page context had none and no key was typed.';
}

/* ------------------------------------------------------------------ */
/* 3. Project page resolver: checkAccess and testConfluenceWrite       */
/* ------------------------------------------------------------------ */

// The Confluence space the test page goes into, and the page title.
const SPACE_KEY = 'FL';
const PAGE_TITLE = 'Spike test';

const resolver = new Resolver();

/**
 * Runs when the R&D claim page opens. Reads the Jira space as the signed-in
 * user, which does two jobs: it shows the page can read Jira, and if the user
 * hasn't yet allowed the app's newest permissions, the NeedsAuthenticationError
 * it throws makes Forge show the "Allow access" prompt. The Rovo actions read
 * as the user too, so allowing access here also lets the agent's actions work.
 */
resolver.define('checkAccess', async ({ context }) => {
  const projectKey = context?.extension?.project?.key;
  if (!projectKey) {
    return { ok: false, error: 'This page did not receive a Jira space key.' };
  }
  try {
    const res = await api.asUser().requestJira(route`/rest/api/3/project/${projectKey}`, {
      headers: { Accept: 'application/json' },
    });
    return res.ok ? { ok: true, projectKey } : { ok: false, projectKey, error: `Jira answered with status ${res.status}.` };
  } catch (err) {
    // Missing consent must reach the platform, which then shows "Allow access".
    if (err instanceof NeedsAuthenticationError) {
      throw err;
    }
    return { ok: false, projectKey, error: describeError(err) };
  }
});

/**
 * Creates a page called "Spike test" in Confluence space FL, using the
 * Confluence REST API v2, called from the backend.
 *
 * It tries as the signed-in user first (asUser), which is the safer default.
 * If that is refused for a reason other than missing consent, it tries again
 * as the app (asApp), so one click tells us which way works.
 *
 * SPIKE ONLY: remove this definition (or limit it to admins) before submission.
 */
resolver.define('testConfluenceWrite', async () => {
  const attempts = [];

  for (const mode of ['asUser', 'asApp']) {
    try {
      const result = await createSpikePage(mode);
      attempts.push(result);
      if (result.ok) {
        return { ok: true, mode, page: result.page, attempts };
      }
    } catch (err) {
      // Missing consent must reach the platform, which then shows "Allow access".
      if (err instanceof NeedsAuthenticationError) {
        throw err;
      }
      attempts.push({ mode, ok: false, step: 'request', error: describeError(err) });
    }
  }

  return { ok: false, attempts };
});

/**
 * Looks up space FL, then creates the page in it.
 * mode is 'asUser' or 'asApp'. Returns a plain object the UI can show.
 */
async function createSpikePage(mode) {
  const client = mode === 'asUser' ? api.asUser() : api.asApp();

  // Step 1: the v2 pages API needs the space's numeric id, so find it by key.
  const spaceRes = await client.requestConfluence(route`/wiki/api/v2/spaces?keys=${SPACE_KEY}`, {
    headers: { Accept: 'application/json' },
  });
  if (!spaceRes.ok) {
    return { mode, ok: false, step: 'find space', status: spaceRes.status, error: await safeText(spaceRes) };
  }
  const spaceData = await spaceRes.json();
  const space = spaceData?.results?.[0];
  if (!space) {
    return { mode, ok: false, step: 'find space', status: 404, error: `No Confluence space with key ${SPACE_KEY} is visible.` };
  }

  // Step 2: create the page. If "Spike test" already exists from an earlier
  // click, Confluence refuses a duplicate title, so add the time and retry once.
  let res = await postPage(client, space.id, PAGE_TITLE);
  if (!res.ok && res.status === 400) {
    const firstError = await safeText(res);
    if (/already exists/i.test(firstError)) {
      res = await postPage(client, space.id, `${PAGE_TITLE} ${new Date().toISOString().slice(11, 19)}`);
    } else {
      return { mode, ok: false, step: 'create page', status: 400, error: firstError };
    }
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

/** Sends the create-page request (Confluence REST API v2, storage format body). */
function postPage(client, spaceId, title) {
  return client.requestConfluence(route`/wiki/api/v2/pages`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      spaceId,
      status: 'current',
      title,
      body: {
        representation: 'storage',
        value: '<p>Created by the R&amp;D Claim Agent Forge app to test writing to Confluence from Jira. Safe to delete.</p>',
      },
    }),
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

/** Turns any thrown error into a short readable line for the UI. */
function describeError(err) {
  const parts = [err?.name, err?.message, err?.status && `status ${err.status}`, err?.errorCode].filter(Boolean);
  return parts.join(' | ') || String(err);
}

// Forge looks up resolver definitions through this export (manifest: index.handler).
export const handler = resolver.getDefinitions();
