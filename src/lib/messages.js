/**
 * Plain sentences for calls to Jira and Confluence that fail: what failed,
 * why if we know, and what to do. No Forge imports, so it can be tested on
 * its own; src/lib/atlassian.js, src/lib/errors.js, src/claims.js and the
 * form draft use it.
 *
 * Jira and Confluence explain errors in JSON, but a proxy, or a product that
 * isn't on the site, can answer with a whole HTML page. Only the short
 * messages inside a JSON answer are kept: HTML and other raw text never reach
 * a person or the agent.
 */

/** The longest detail kept from an error answer, in characters. */
const MAX_DETAIL = 200;

/** The longest message kept from an unexpected error, in characters. */
const MAX_UNEXPECTED = 200;

/** Text without markup, on one line. */
function oneLine(text) {
  return String(text ?? '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Text cut to a length, with … when something was cut. */
function cut(text, length) {
  return text.length > length ? `${text.slice(0, length - 1).trimEnd()}…` : text;
}

/** Text without full stops or spaces at the end, ready to go inside a sentence. */
function trimEnd(text) {
  return String(text ?? '').replace(/[.\s]+$/, '');
}

/**
 * The readable part of an error answer's body, on one line: Jira's
 * errorMessages and errors, Confluence's errors[].title and detail, or a
 * message field. '' for an empty body, an HTML page or any other text.
 */
export function errorDetail(body) {
  const text = String(body ?? '').trim();
  if (!text) return '';
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return '';
  }
  if (!parsed || typeof parsed !== 'object') return '';

  const parts = [];
  const add = (value) => {
    if (typeof value === 'string') {
      const line = oneLine(value);
      if (line && !parts.includes(line)) parts.push(line);
    }
  };
  if (Array.isArray(parsed.errorMessages)) parsed.errorMessages.forEach(add);
  if (Array.isArray(parsed.errors)) {
    for (const item of parsed.errors) {
      if (typeof item === 'string') add(item);
      else if (item && typeof item === 'object') {
        add(item.title);
        add(item.detail);
      }
    }
  } else if (parsed.errors && typeof parsed.errors === 'object') {
    Object.values(parsed.errors).forEach(add);
  }
  add(parsed.message);
  return cut(parts.map(trimEnd).join('. '), MAX_DETAIL);
}

/**
 * A plain sentence for a failed call to Jira or Confluence. what names the
 * call, such as "Reading FL-1"; detail is errorDetail() of the answer.
 */
export function apiErrorSentence({ what, status, detail = '' }) {
  const subject = oneLine(what) || 'A call to Jira or Confluence';
  const code = Number(status);
  if (code === 401 || code === 403) {
    return (
      `${subject} failed: permission was refused (status ${code}). You may not be allowed to see this, or the app may ` +
      'need your permission again: open the R&D claim page in the Jira space and click Allow access if it asks.'
    );
  }
  if (code === 404) {
    return `${subject} failed: it wasn't found (status 404). The key may be wrong, it may have been deleted, or you may not be allowed to see it.`;
  }
  if (code === 429) return `${subject} failed: the site is busy (status 429). Wait a minute, then try again.`;
  if (code >= 500) return `${subject} failed: the site had a problem (status ${code}). Try again in a few minutes.`;
  const why = detail ? ` Jira or Confluence said: ${trimEnd(detail)}.` : '';
  return `${subject} failed (status ${Number.isFinite(code) ? code : 'unknown'}).${why}`;
}

/** A plain sentence for an error that didn't come from Jira or Confluence. */
export function unexpectedErrorSentence(message) {
  const text = cut(trimEnd(oneLine(message)), MAX_UNEXPECTED);
  return text
    ? `Something went wrong in the app (${text}). Try again in a minute.`
    : 'Something went wrong in the app. Try again in a minute.';
}

/**
 * Why a Confluence page linked to an epic couldn't be read, for the evidence
 * and the checks. sentence is the general one from apiErrorSentence().
 */
export function pageReadError({ status, sentence }) {
  const code = Number(status);
  if (code === 404) {
    return "The page wasn't found (status 404): it may have been deleted or moved, or you may not be allowed to see it.";
  }
  if (code === 401 || code === 403) {
    return (
      `You aren't allowed to read the page, or the app needs your permission again (status ${code}): ` +
      'open the R&D claim page in the Jira space and click Allow access if it asks.'
    );
  }
  return sentence || "The page couldn't be read.";
}

/**
 * Why the form draft couldn't find its Confluence space. A 401, 403 or 404
 * here usually means Confluence isn't on the site, the app isn't connected to
 * it, or the space doesn't exist.
 */
export function draftSpaceError({ spaceKey, status, sentence }) {
  const code = Number(status);
  if (code === 401 || code === 403 || code === 404) {
    return (
      `Nothing was written: the app couldn't reach Confluence space ${spaceKey} (status ${code}). The draft is a ` +
      `Confluence page, so it needs Confluence on this site, with a space whose key is ${spaceKey}, and R&D Claim ` +
      'Agent connected to Confluence as well as Jira. You can choose another space on the Settings tab.'
    );
  }
  return `Nothing was written. ${sentence}`;
}

/** Why the form draft page couldn't be added to its Confluence space. */
export function draftWriteError({ spaceKey, status, sentence }) {
  const code = Number(status);
  if (code === 401 || code === 403) {
    return (
      `Nothing was written: Confluence didn't let you add the draft page to space ${spaceKey} (status ${code}). ` +
      'You need permission to add pages there: ask a Confluence admin, or choose another space on the Settings tab.'
    );
  }
  return `The draft could not be made. ${sentence}`;
}
