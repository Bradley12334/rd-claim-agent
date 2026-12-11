/**
 * Turning failures into plain sentences, shared by the Rovo actions and the
 * project page.
 *
 * Missing consent is never turned into a sentence: NeedsAuthenticationError
 * has to reach Forge, which then shows the person an "Allow access" prompt.
 */
import { NeedsAuthenticationError } from '@forge/api';
import { ProductApiError } from './atlassian.js';

/** True when Forge needs the person's permission before the app can act as them. */
export function isConsentError(err) {
  return err instanceof NeedsAuthenticationError || err?.name === 'NeedsAuthenticationError' || err?.code === 'NEEDS_AUTHENTICATION_ERR';
}

/** A short explanation of a failed call that the agent or the page can pass on. */
export function describeError(err) {
  if (err instanceof ProductApiError) {
    if (err.status === 401 || err.status === 403) {
      return (
        `${err.message}. The user may not have permission to see this, or the app may need their permission again: ` +
        'ask them to open the R&D claim page in the Jira space once and click Allow access if it asks.'
      );
    }
    if (err.status === 404) return `${err.message}. Check the key: it may be wrong, or the user can't see that item.`;
    return err.message;
  }
  return `Unexpected error: ${err?.message ?? String(err)}`;
}
