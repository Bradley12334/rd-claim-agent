#!/usr/bin/env node
/**
 * scripts/seed.mjs
 *
 * Loads Fernhill Labs, the fictional company in seed/fernhill-labs.json, onto
 * the demo site:
 *   - one Confluence page per project in Confluence space FL (6 pages),
 *   - one epic per project in Jira space FL (8 epics), each with a link to its
 *     Confluence page when it has one,
 *   - the work items under each epic (41), with their comments and worklogs.
 *
 * Run it from the app folder:
 *   node scripts/seed.mjs --dry-run   prints what it would create, calls nothing
 *   node scripts/seed.mjs             creates everything
 *
 * It is safe to run again. Progress is saved after every call in
 * seed/seed-state.json, and seed/key-map.json maps each ref (P1, P1-3 and so
 * on) to its Jira key. A re-run skips whatever was already made, so if it stops
 * on an error, fix the problem and run it again.
 *
 * Settings come from .env in the app folder, which git ignores:
 *   ATLASSIAN_SITE=https://your-site.atlassian.net
 *   ATLASSIAN_EMAIL=you@example.com
 *   ATLASSIAN_API_TOKEN=a plain API token from id.atlassian.com
 *
 * Needs Node 22 or later and nothing else (it uses the built-in fetch).
 * It never reads seed/answer-labels.json, which must stay off the demo site.
 */
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/* ------------------------------------------------------------------ */
/* Files and settings                                                  */
/* ------------------------------------------------------------------ */

// The app folder is one level up from this script, wherever it is run from.
const APP_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');
const SEED_FILE = join(APP_DIR, 'seed', 'fernhill-labs.json');
const STATE_FILE = join(APP_DIR, 'seed', 'seed-state.json');
const KEY_MAP_FILE = join(APP_DIR, 'seed', 'key-map.json');
const LOG_FILE = join(APP_DIR, 'seed', 'seed.log');
const ENV_FILE = join(APP_DIR, '.env');

// Pause between calls, so the script stays well inside Atlassian's rate limits.
const PAUSE_MS = 300;

// The placeholder values in a fresh .env, which mean "not filled in yet".
const PLACEHOLDER_EMAIL = 'you@example.com';
const PLACEHOLDER_TOKEN = 'paste-the-token-here';

/** An error we expect and can explain. main() prints its message and stops. */
class SeedError extends Error {}

/* ------------------------------------------------------------------ */
/* Main                                                                */
/* ------------------------------------------------------------------ */

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  const data = readSeedData();
  const totals = countEverything(data);

  console.log(dryRun ? 'Fernhill Labs seed: dry run, nothing will be created.' : 'Fernhill Labs seed');
  console.log(`Jira space ${data.company.jiraProjectKey}, Confluence space ${data.company.confluenceSpaceKey}\n`);
  for (const project of data.projects) {
    console.log(`  ${describeProject(project)}`);
  }
  console.log(`\n${describeTotals(totals)}`);

  if (dryRun) {
    console.log(`\n${describeEnvForDryRun()}`);
    return;
  }

  const env = readEnv();
  const state = loadState(env.site);
  log(`\nStarting on ${env.site}`);

  const ctx = await preflight(env, data);
  const made = { pages: 0, epics: 0, issues: 0, links: 0, comments: 0, worklogs: 0 };

  for (const project of data.projects) {
    const page = await ensurePage(env, ctx, state, data, project, made);

    // The epic for the project.
    const epic = await ensureIssue(env, ctx, state, data, made, {
      ref: project.ref,
      typeName: 'Epic',
      summary: project.epic.summary,
      description: project.epic.description,
      labels: project.epic.labels,
    });

    // A link from the epic to its Confluence page, shown under the epic's links in Jira.
    if (page && epic.linkedPageId !== page.id) {
      await call(env, 'POST', `/rest/api/3/issue/${epic.key}/remotelink`, {
        // The same globalId on a re-run updates the link instead of adding a second one.
        globalId: `fernhill-seed:confluence-page:${page.id}`,
        relationship: 'Confluence page',
        object: { url: page.url, title: page.title },
      });
      epic.linkedPageId = page.id;
      saveState(state, data);
      made.links += 1;
      log(`  Linked ${epic.key} to "${page.title}"`);
    }

    // The work items under the epic, each with its comments and worklogs.
    for (const issue of project.issues) {
      const item = await ensureIssue(env, ctx, state, data, made, {
        ref: issue.ref,
        typeName: issue.type,
        summary: issue.summary,
        description: issue.description,
        labels: issue.labels,
        parentKey: epic.key,
      });
      await addComments(env, state, data, made, item, issue);
      await addWorklogs(env, state, data, made, item, issue);
    }
  }

  // Final report.
  const keyMap = buildKeyMap(state, data);
  log('\nDone. Fernhill Labs is on the site.');
  log(describeTotals(totals));
  log(
    `Made this run: ${made.pages} pages, ${made.epics} epics, ${made.issues} work items, ` +
      `${made.links} page links, ${made.comments} comments, ${made.worklogs} worklogs ` +
      `(${callCount} calls).`
  );
  log('\nEpics:');
  for (const project of data.projects) {
    log(`  ${(keyMap[project.ref] ?? '?').padEnd(7)} ${project.epic.summary}`);
  }
  log(`\nseed/key-map.json has ${Object.keys(keyMap).length} entries.`);
}

/* ------------------------------------------------------------------ */
/* Reading the seed data and counting it                               */
/* ------------------------------------------------------------------ */

/** Reads seed/fernhill-labs.json and checks the parts the script relies on. */
function readSeedData() {
  let data;
  try {
    data = JSON.parse(readFileSync(SEED_FILE, 'utf8'));
  } catch (err) {
    throw new SeedError(`Could not read seed/fernhill-labs.json: ${err.message}`);
  }

  const problems = [];
  const refs = new Set();
  if (!data?.company?.jiraProjectKey || !data?.company?.confluenceSpaceKey) {
    problems.push('company.jiraProjectKey and company.confluenceSpaceKey are required');
  }
  for (const project of data?.projects ?? []) {
    for (const ref of [project.ref, ...(project.issues ?? []).map((issue) => issue.ref)]) {
      if (!ref || refs.has(ref)) problems.push(`missing or repeated ref "${ref}"`);
      refs.add(ref);
    }
    if (!project.epic?.summary) problems.push(`${project.ref} has no epic summary`);
    if (project.page && (!project.page.title || !project.page.storage)) {
      problems.push(`${project.ref} has a page without a title or body`);
    }
    for (const issue of project.issues ?? []) {
      if (!issue.summary || !issue.type) problems.push(`${issue.ref} needs a summary and a type`);
      for (const worklog of issue.worklogs ?? []) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(worklog.date ?? '') || !(worklog.hours > 0)) {
          problems.push(`${issue.ref} has a worklog with a bad date or hours: ${JSON.stringify(worklog)}`);
        }
      }
    }
  }
  if (!data?.projects?.length) problems.push('there are no projects');
  if (problems.length) {
    throw new SeedError(`seed/fernhill-labs.json has problems:\n  - ${problems.join('\n  - ')}`);
  }
  return data;
}

/** Adds up what the seed file will create. */
function countEverything(data) {
  const totals = { pages: 0, epics: 0, issues: 0, comments: 0, worklogs: 0, hours: 0 };
  for (const project of data.projects) {
    totals.epics += 1;
    if (project.page) totals.pages += 1;
    for (const issue of project.issues) {
      totals.issues += 1;
      totals.comments += (issue.comments ?? []).length;
      totals.worklogs += (issue.worklogs ?? []).length;
      totals.hours += sumHours(issue.worklogs);
    }
  }
  return totals;
}

function sumHours(worklogs = []) {
  return worklogs.reduce((sum, worklog) => sum + worklog.hours, 0);
}

function describeProject(project) {
  const issues = project.issues;
  const comments = issues.reduce((n, issue) => n + (issue.comments ?? []).length, 0);
  const worklogs = issues.reduce((n, issue) => n + (issue.worklogs ?? []).length, 0);
  const hours = issues.reduce((n, issue) => n + sumHours(issue.worklogs), 0);
  const page = project.page ? `page "${project.page.title}"` : 'no page';
  return (
    `${project.ref.padEnd(3)} ${project.epic.summary}: ${plural(issues.length, 'work item')}, ` +
    `${plural(comments, 'comment')}, ${plural(worklogs, 'worklog')}, ${hours} hours, ${page}`
  );
}

/** "1 comment", "2 comments". */
function plural(count, word) {
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}

function describeTotals(t) {
  return (
    `Totals: ${t.pages} pages, ${t.epics} epics, ${t.issues} issues, ` +
    `${t.comments} comments, ${t.worklogs} worklogs, ${t.hours} hours`
  );
}

/* ------------------------------------------------------------------ */
/* .env                                                                */
/* ------------------------------------------------------------------ */

/** Reads KEY=value lines from .env. Lines starting with # are comments. */
function parseEnvFile() {
  if (!existsSync(ENV_FILE)) return null;
  const values = {};
  for (const rawLine of readFileSync(ENV_FILE, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 1) continue;
    let value = line.slice(eq + 1).trim();
    // Allow values wrapped in quotes.
    if (/^(['"]).*\1$/.test(value)) value = value.slice(1, -1);
    values[line.slice(0, eq).trim()] = value;
  }
  return values;
}

/** Turns "your-site.atlassian.net" or "https://your-site.atlassian.net/" into "https://your-site.atlassian.net". */
function normaliseSite(site = '') {
  let value = site.trim().replace(/\/+$/, '');
  if (value && !/^https?:\/\//i.test(value)) value = `https://${value}`;
  return value;
}

/** The dry run only reports whether .env is ready. It never prints the email or the token. */
function describeEnvForDryRun() {
  const values = parseEnvFile();
  if (!values) return '.env: not found. Create it in the app folder before the real run.';
  const site = normaliseSite(values.ATLASSIAN_SITE);
  const email = values.ATLASSIAN_EMAIL && values.ATLASSIAN_EMAIL !== PLACEHOLDER_EMAIL ? 'set' : 'not set yet';
  const token = values.ATLASSIAN_API_TOKEN && values.ATLASSIAN_API_TOKEN !== PLACEHOLDER_TOKEN ? 'set' : 'not set yet';
  return `.env: site ${site || 'not set yet'}, email ${email}, token ${token}.`;
}

/** Reads and checks the three settings the real run needs. */
function readEnv() {
  const values = parseEnvFile();
  if (!values) {
    throw new SeedError(
      'There is no .env file in the app folder. Create it with ATLASSIAN_SITE, ATLASSIAN_EMAIL and ATLASSIAN_API_TOKEN.'
    );
  }
  const site = normaliseSite(values.ATLASSIAN_SITE);
  const email = (values.ATLASSIAN_EMAIL ?? '').trim();
  const token = (values.ATLASSIAN_API_TOKEN ?? '').trim();

  if (!/^https:\/\/[a-z0-9-]+\.atlassian\.net$/i.test(site)) {
    throw new SeedError('ATLASSIAN_SITE in .env should look like https://your-site.atlassian.net');
  }
  if (!email.includes('@') || email === PLACEHOLDER_EMAIL) {
    throw new SeedError('ATLASSIAN_EMAIL in .env should be the email you sign in to Atlassian with.');
  }
  if (!token || token === PLACEHOLDER_TOKEN) {
    throw new SeedError('ATLASSIAN_API_TOKEN in .env is still empty. Paste the fernhill-seed API token there.');
  }
  return { site, auth: `Basic ${Buffer.from(`${email}:${token}`).toString('base64')}` };
}

/* ------------------------------------------------------------------ */
/* Saved progress                                                      */
/* ------------------------------------------------------------------ */

/**
 * seed/seed-state.json remembers what has been made on one site:
 *   pages: ref -> { id, title, url }
 *   items: ref -> { key, comments, worklogs, linkedPageId }
 * comments and worklogs count how many of the issue's entries are done.
 */
function loadState(site) {
  if (!existsSync(STATE_FILE)) return { site, pages: {}, items: {} };
  const state = JSON.parse(readFileSync(STATE_FILE, 'utf8'));
  if (state.site !== site) {
    throw new SeedError(
      `seed/seed-state.json is for ${state.site}, but .env points at ${site}. ` +
        'To load Fernhill Labs onto a different site, delete seed/seed-state.json and seed/key-map.json first.'
    );
  }
  state.pages ??= {};
  state.items ??= {};
  return state;
}

/** Writes the progress file and the key map. Called after every change. */
function saveState(state, data) {
  writeFileSync(STATE_FILE, `${JSON.stringify(state, null, 2)}\n`);
  writeFileSync(KEY_MAP_FILE, `${JSON.stringify(buildKeyMap(state, data), null, 2)}\n`);
}

/** ref -> Jira key, in the order of the seed file: P1, P1-1, P1-2 ... P8-3. */
function buildKeyMap(state, data) {
  const keyMap = {};
  for (const project of data.projects) {
    for (const ref of [project.ref, ...project.issues.map((issue) => issue.ref)]) {
      if (state.items[ref]?.key) keyMap[ref] = state.items[ref].key;
    }
  }
  return keyMap;
}

/* ------------------------------------------------------------------ */
/* Talking to the site                                                 */
/* ------------------------------------------------------------------ */

let lastCallAt = 0;
let callCount = 0;

/**
 * Sends one REST call and returns the parsed JSON (or null for an empty body).
 * Waits PAUSE_MS between calls. If Atlassian says "too many requests" (429) it
 * waits and tries again, up to three times. Any other failure stops the script.
 */
async function call(env, method, path, body) {
  for (let attempt = 1; ; attempt += 1) {
    const wait = lastCallAt + PAUSE_MS - Date.now();
    if (wait > 0) await sleep(wait);
    lastCallAt = Date.now();
    callCount += 1;

    let res;
    try {
      res = await fetch(`${env.site}${path}`, {
        method,
        headers: {
          Authorization: env.auth,
          Accept: 'application/json',
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch (err) {
      throw new SeedError(`${method} ${path} could not reach ${env.site}: ${err.message}`);
    }

    if (res.status === 429 && attempt <= 3) {
      const seconds = Number(res.headers.get('retry-after')) || 5 * attempt;
      log(`  Atlassian asked us to slow down. Waiting ${seconds} seconds, then trying again.`);
      await sleep(seconds * 1000);
      continue;
    }

    const text = await res.text();
    if (!res.ok) throw new SeedError(describeFailure(method, path, res.status, text));
    if (!text) return null;
    try {
      return JSON.parse(text);
    } catch {
      throw new SeedError(`${method} ${path} returned something that isn't JSON: ${text.slice(0, 300)}`);
    }
  }
}

/** A readable message for a failed call, with the start of the response body. */
function describeFailure(method, path, status, text) {
  const detail = text.replace(/\s+/g, ' ').slice(0, 800);
  if (status === 401) {
    return (
      `The site refused the email and token in .env (401). Check that ATLASSIAN_EMAIL is the email you sign in with ` +
      `and that ATLASSIAN_API_TOKEN is the whole fernhill-seed token, made with "Create API token" (not the one with scopes).`
    );
  }
  return `${method} ${path} failed with status ${status}: ${detail}`;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Prints a line and keeps a copy in seed/seed.log, which git ignores. Never logs the email or token. */
function log(line) {
  console.log(line);
  try {
    appendFileSync(LOG_FILE, `${line.startsWith('\n') ? '\n' : ''}${new Date().toISOString()} ${line.trimStart()}\n`);
  } catch {
    // The log file is only a convenience.
  }
}

/* ------------------------------------------------------------------ */
/* Checks before creating anything                                     */
/* ------------------------------------------------------------------ */

/**
 * Read-only checks: the token works, Jira space FL exists and has the work
 * types we need, and Confluence space FL exists. Returns what the create calls
 * need (ids and any extra required fields).
 */
async function preflight(env, data) {
  const projectKey = data.company.jiraProjectKey;
  const spaceKey = data.company.confluenceSpaceKey;

  const me = await call(env, 'GET', '/rest/api/3/myself');
  log(`Signed in as ${me.displayName}.`);

  // The work types (issue types) that can be created in the Jira space.
  const typePage = await call(env, 'GET', `/rest/api/3/issue/createmeta/${encodeURIComponent(projectKey)}/issuetypes?maxResults=200`);
  const types = typePage?.issueTypes ?? typePage?.values ?? [];
  const neededTypes = ['Epic', ...new Set(data.projects.flatMap((project) => project.issues.map((issue) => issue.type)))];

  const typeIds = {};
  const extraFields = {};
  for (const name of neededTypes) {
    const type = types.find((t) => t.name?.toLowerCase() === name.toLowerCase() && !t.subtask);
    if (!type) {
      throw new SeedError(
        `Jira space ${projectKey} has no "${name}" work type. It has: ${types.map((t) => t.name).join(', ') || 'none'}. ` +
          'Check ATLASSIAN_SITE and that space FL exists.'
      );
    }
    typeIds[name] = type.id;

    // Look for required fields this script doesn't fill. Older company-managed
    // spaces need an "Epic Name" on epics, which we can fill with the summary.
    const fieldPage = await call(
      env,
      'GET',
      `/rest/api/3/issue/createmeta/${encodeURIComponent(projectKey)}/issuetypes/${type.id}?maxResults=200`
    );
    const fields = fieldPage?.fields ?? fieldPage?.values ?? fieldPage?.results ?? [];
    const handled = new Set(['project', 'issuetype', 'summary', 'description', 'labels', 'parent', 'reporter', 'assignee', 'priority']);
    for (const field of fields) {
      const id = field.fieldId ?? field.key;
      if (!field.required || field.hasDefaultValue || handled.has(id)) continue;
      if (field.name === 'Epic Name') {
        extraFields[name] = { ...(extraFields[name] ?? {}), [id]: 'USE_SUMMARY' };
        continue;
      }
      throw new SeedError(
        `Creating a ${name} in Jira space ${projectKey} needs the field "${field.name}", which this script doesn't fill. ` +
          'Make that field optional in the space settings, then run the script again.'
      );
    }
  }

  // The Confluence space, whose numeric id the pages API needs.
  const spaces = await call(env, 'GET', `/wiki/api/v2/spaces?keys=${encodeURIComponent(spaceKey)}`);
  const space = spaces?.results?.[0];
  if (!space) {
    throw new SeedError(`There is no Confluence space with key ${spaceKey} on ${env.site}, or this account can't see it.`);
  }

  log(`Found Jira space ${projectKey} and Confluence space ${spaceKey}. Creating now.\n`);
  return { projectKey, spaceKey, spaceId: space.id, typeIds, extraFields };
}

/* ------------------------------------------------------------------ */
/* Creating things                                                     */
/* ------------------------------------------------------------------ */

/** Creates the project's Confluence page, or finds it if a stopped run already made it. */
async function ensurePage(env, ctx, state, data, project, made) {
  if (!project.page) return null;
  if (state.pages[project.ref]) return state.pages[project.ref];

  const { title, storage } = project.page;
  const found = await call(
    env,
    'GET',
    `/wiki/api/v2/pages?space-id=${ctx.spaceId}&title=${encodeURIComponent(title)}&status=current&limit=5`
  );
  let page = found?.results?.find((p) => p.title === title);
  if (page) {
    log(`Found Confluence page "${title}" from an earlier run`);
  } else {
    page = await call(env, 'POST', '/wiki/api/v2/pages', {
      spaceId: ctx.spaceId,
      status: 'current',
      title,
      body: { representation: 'storage', value: storage },
    });
    made.pages += 1;
    log(`Created Confluence page "${title}"`);
  }

  const path = page?._links?.webui ?? `/spaces/${ctx.spaceKey}/pages/${page.id}`;
  state.pages[project.ref] = { id: String(page.id), title, url: `${env.site}/wiki${path}` };
  saveState(state, data);
  return state.pages[project.ref];
}

/** Creates an epic or work item unless the saved progress says it exists. */
async function ensureIssue(env, ctx, state, data, made, { ref, typeName, summary, description, labels, parentKey }) {
  if (state.items[ref]?.key) return state.items[ref];

  const fields = {
    project: { key: ctx.projectKey },
    issuetype: { id: ctx.typeIds[typeName] },
    summary,
    description: textToAdf(description),
  };
  if (labels?.length) fields.labels = labels;
  if (parentKey) fields.parent = { key: parentKey };
  for (const [fieldId, value] of Object.entries(ctx.extraFields[typeName] ?? {})) {
    fields[fieldId] = value === 'USE_SUMMARY' ? summary : value;
  }

  const created = await call(env, 'POST', '/rest/api/3/issue', { fields });
  state.items[ref] = { key: created.key, comments: 0, worklogs: 0 };
  saveState(state, data);
  if (typeName === 'Epic') {
    made.epics += 1;
    log(`Created epic ${created.key} ${summary}`);
  } else {
    made.issues += 1;
    log(`  Created ${created.key} ${summary}`);
  }
  return state.items[ref];
}

/** Adds the issue's comments that aren't there yet. */
async function addComments(env, state, data, made, item, issue) {
  const comments = issue.comments ?? [];
  for (let i = item.comments ?? 0; i < comments.length; i += 1) {
    await call(env, 'POST', `/rest/api/3/issue/${item.key}/comment`, { body: textToAdf(comments[i]) });
    item.comments = i + 1;
    saveState(state, data);
    made.comments += 1;
  }
}

/** Adds the issue's worklogs that aren't there yet, each starting at 09:00 on its date. */
async function addWorklogs(env, state, data, made, item, issue) {
  const worklogs = issue.worklogs ?? [];
  for (let i = item.worklogs ?? 0; i < worklogs.length; i += 1) {
    const { date, hours } = worklogs[i];
    await call(env, 'POST', `/rest/api/3/issue/${item.key}/worklog?adjustEstimate=leave`, {
      started: `${date}T09:00:00.000+0000`,
      timeSpentSeconds: Math.round(hours * 3600),
    });
    item.worklogs = i + 1;
    saveState(state, data);
    made.worklogs += 1;
  }
}

/**
 * Turns plain text into Atlassian Document Format, which Jira needs for
 * descriptions and comments. Blank lines start a new paragraph, and a single
 * line break stays a line break.
 */
function textToAdf(text) {
  const paragraphs = String(text ?? '')
    .split(/\n\s*\n/)
    .map((paragraph) => paragraph.trim())
    .filter(Boolean)
    .map((paragraph) => ({
      type: 'paragraph',
      content: paragraph
        .split('\n')
        .flatMap((line, i) => (i === 0 ? [line] : [null, line]))
        .filter((part) => part !== '')
        .map((part) => (part === null ? { type: 'hardBreak' } : { type: 'text', text: part })),
    }));
  return { type: 'doc', version: 1, content: paragraphs.length ? paragraphs : [{ type: 'paragraph', content: [] }] };
}

/* ------------------------------------------------------------------ */

main().catch((err) => {
  if (err instanceof SeedError) {
    log(`\nStopped: ${err.message}`);
    console.log('\nFix the problem and run node scripts/seed.mjs again. It skips everything it already made.');
  } else {
    log(`\nStopped on an unexpected error: ${err?.stack ?? err}`);
  }
  process.exitCode = 1;
});
