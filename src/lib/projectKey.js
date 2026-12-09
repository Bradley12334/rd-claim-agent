/**
 * Working out which Jira space (project) an action is about.
 * Pure functions with no Forge imports, so they can be unit tested.
 */

/**
 * Reads the key of the Jira space the user is looking at from the context
 * Rovo passes to an action (payload.context). Tries, in order:
 *   1. context.jira.projectKey, which Rovo sends on most Jira pages,
 *   2. the start of context.jira.issueKey (FL-12 gives FL),
 *   3. the page address, such as .../jira/software/projects/FL/boards/179.
 * Returns { key, source } where source says where the key came from, or null.
 */
export function projectKeyFromContext(context) {
  const jira = context?.jira ?? {};

  if (typeof jira.projectKey === 'string' && jira.projectKey.trim()) {
    return { key: jira.projectKey.trim().toUpperCase(), source: 'read from the page context' };
  }

  if (typeof jira.issueKey === 'string' && /^[A-Za-z][A-Za-z0-9_]*-\d+$/.test(jira.issueKey.trim())) {
    const issueKey = jira.issueKey.trim().toUpperCase();
    return { key: issueKey.split('-')[0], source: `taken from issue ${issueKey} in the page context` };
  }

  const fromUrl = typeof jira.url === 'string' ? jira.url.match(/\/projects\/([A-Z][A-Z0-9_]*)(?=[/?#]|$)/) : null;
  if (fromUrl) {
    return { key: fromUrl[1], source: 'read from the page address in the context' };
  }

  return null;
}

/** Trims a key the user or agent typed and makes it upper case. Anything that isn't text gives ''. */
export function cleanKey(value) {
  return typeof value === 'string' ? value.trim().toUpperCase() : '';
}

/** True for a Jira space (project) key such as FL or RD_2025. */
export function isProjectKey(value) {
  return /^[A-Z][A-Z0-9_]*$/.test(value ?? '');
}

/** True for a work item (issue) key such as FL-12. */
export function isIssueKey(value) {
  return /^[A-Z][A-Z0-9_]*-\d+$/.test(value ?? '');
}

/**
 * The space key an action should use: the key typed in the action's input if
 * there is one, otherwise the space the user is looking at.
 * Returns { key, source } or null.
 */
export function chooseProjectKey(typedKey, context) {
  const typed = cleanKey(typedKey);
  if (typed) return { key: typed, source: 'given in the request' };
  return projectKeyFromContext(context);
}
