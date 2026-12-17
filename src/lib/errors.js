/**
 * Turning failures into plain sentences, shared by the Rovo actions and the
 * project page.
 *
 * Missing consent is never turned into a sentence: NeedsAuthenticationError
 * has to reach Forge, which then shows the person an "Allow access" prompt.
 */
import { NeedsAuthenticationError } from '@forge/api';
import { ProductApiError } from './atlassian.js';
import { unexpectedErrorSentence } from './messages.js';

/** True when Forge needs the person's permission before the app can act as them. */
export function isConsentError(err) {
  return err instanceof NeedsAuthenticationError || err?.name === 'NeedsAuthenticationError' || err?.code === 'NEEDS_AUTHENTICATION_ERR';
}

/**
 * A plain sentence about a failure that the agent or the page can pass on:
 * what failed and what to do, never a stack trace or an HTML page. A Jira or
 * Confluence error already carries one (readJson in src/lib/atlassian.js).
 */
export function describeError(err) {
  if (err instanceof ProductApiError) return err.message;
  return unexpectedErrorSentence(err?.message ?? String(err ?? ''));
}
