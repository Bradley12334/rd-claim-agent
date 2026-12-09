/**
 * Turning Jira and Confluence rich text into plain text the agent can read.
 *
 *   adfToText:     Jira descriptions and comments, which come as Atlassian
 *                  Document Format (ADF), a JSON tree of nodes.
 *   storageToText: Confluence page bodies in "storage format", which is XHTML
 *                  with some Confluence tags (ac:..., ri:...).
 *   trimText:      shortens text to a maximum length.
 *
 * Pure functions with no Forge imports, so they can be unit tested.
 */

/* ------------------------------------------------------------------ */
/* Atlassian Document Format (ADF)                                     */
/* ------------------------------------------------------------------ */

/**
 * Converts an ADF document (or a single ADF node) to plain text.
 * Paragraphs are separated by a blank line, list items start with "- " or
 * "1. ", headings start with "#", and table cells are separated by " | ".
 * A plain string is returned as it is, since older Jira APIs send text.
 */
export function adfToText(doc) {
  if (doc === null || doc === undefined) return '';
  if (typeof doc === 'string') return tidy(doc);
  const nodes = doc.type === 'doc' ? doc.content ?? [] : [doc];
  return tidy(renderBlocks(nodes, ''));
}

/** Renders block nodes one after another, with a blank line between them. */
function renderBlocks(nodes, indent) {
  return (nodes ?? [])
    .map((node) => renderBlock(node, indent))
    .filter((text) => text.trim() !== '')
    .join('\n\n');
}

/** Renders one block node. indent is added to the start of every line. */
function renderBlock(node, indent) {
  switch (node?.type) {
    case 'paragraph':
      return indentLines(renderInline(node.content), indent);
    case 'heading':
      return indentLines(`${'#'.repeat(node.attrs?.level ?? 2)} ${renderInline(node.content)}`, indent);
    case 'bulletList':
      return renderList(node, indent, () => '- ');
    case 'orderedList': {
      const first = Number(node.attrs?.order) || 1;
      return renderList(node, indent, (i) => `${first + i}. `);
    }
    case 'taskList':
      return (node.content ?? [])
        .map((item) => indentLines(`- [${item.attrs?.state === 'DONE' ? 'x' : ' '}] ${renderInline(item.content)}`, indent))
        .join('\n');
    case 'decisionList':
      return (node.content ?? []).map((item) => indentLines(`- ${renderInline(item.content)}`, indent)).join('\n');
    case 'codeBlock':
      return indentLines((node.content ?? []).map((part) => part.text ?? '').join(''), indent);
    case 'blockquote':
      return indentLines(
        renderBlocks(node.content, '')
          .split('\n')
          .map((line) => `> ${line}`)
          .join('\n'),
        indent
      );
    case 'rule':
      return `${indent}---`;
    case 'table':
      return (node.content ?? [])
        .map((row) =>
          indentLines(
            (row.content ?? []).map((cell) => renderBlocks(cell.content, '').replace(/\s*\n+\s*/g, ' ')).join(' | '),
            indent
          )
        )
        .join('\n');
    case 'blockCard':
    case 'embedCard':
      return node.attrs?.url ? `${indent}${node.attrs.url}` : '';
    case 'expand':
    case 'nestedExpand':
      return [node.attrs?.title ? `${indent}${node.attrs.title}` : '', renderBlocks(node.content, indent)]
        .filter(Boolean)
        .join('\n');
    case 'mediaSingle':
    case 'mediaGroup':
    case 'media':
      return ''; // Attachments and images have no text to show.
    default:
      // Panels, layouts and anything newer: show whatever text they hold.
      if (Array.isArray(node?.content)) {
        return node.content.every(isInlineNode)
          ? indentLines(renderInline(node.content), indent)
          : renderBlocks(node.content, indent);
      }
      return node?.text ? `${indent}${node.text}` : '';
  }
}

/** Renders a bullet or numbered list. marker(i) gives the start of item i. */
function renderList(list, indent, marker) {
  return (list.content ?? [])
    .map((item, i) => {
      const prefix = marker(i);
      const [first, ...rest] = item.content ?? [];
      // The item's first block shares the line with the marker. Later lines of
      // it, and nested lists, are indented under the item.
      const firstText = first ? renderBlock(first, '') : '';
      const lines = [indent + prefix + firstText.replace(/\n/g, `\n${indent}${' '.repeat(prefix.length)}`)];
      for (const block of rest) lines.push(renderBlock(block, `${indent}  `));
      return lines.filter((line) => line.trim() !== '').join('\n');
    })
    .join('\n');
}

const INLINE_TYPES = new Set(['text', 'hardBreak', 'mention', 'emoji', 'inlineCard', 'date', 'status', 'placeholder', 'mediaInline']);

function isInlineNode(node) {
  return INLINE_TYPES.has(node?.type);
}

/** Renders inline nodes (text, mentions, links and so on) as one string. */
function renderInline(nodes) {
  return (nodes ?? [])
    .map((node) => {
      switch (node?.type) {
        case 'text':
          return node.text ?? '';
        case 'hardBreak':
          return '\n';
        case 'mention':
          return node.attrs?.text ?? '@someone';
        case 'emoji':
          return node.attrs?.text ?? node.attrs?.shortName ?? '';
        case 'inlineCard':
          return node.attrs?.url ?? '';
        case 'date': {
          const time = Number(node.attrs?.timestamp);
          return Number.isFinite(time) ? new Date(time).toISOString().slice(0, 10) : '';
        }
        case 'status':
          return node.attrs?.text ?? '';
        default:
          return node?.text ?? (Array.isArray(node?.content) ? renderInline(node.content) : '');
      }
    })
    .join('');
}

function indentLines(text, indent) {
  if (!indent) return text;
  return text
    .split('\n')
    .map((line) => (line ? indent + line : line))
    .join('\n');
}

/* ------------------------------------------------------------------ */
/* Confluence storage format                                           */
/* ------------------------------------------------------------------ */

const NAMED_ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  hellip: '…',
  pound: '£',
  euro: '€',
  times: '×',
  bull: '•',
  middot: '·',
  deg: '°',
  copy: '©',
  reg: '®',
  trade: '™',
};

/** Replaces HTML entities such as &amp;, &#163; and &#xA3; with the characters they stand for. */
export function decodeEntities(text) {
  return String(text ?? '').replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name) => {
    if (name[0] === '#') {
      const code = name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return NAMED_ENTITIES[name.toLowerCase()] ?? whole;
  });
}

/**
 * Converts a Confluence page body in storage format to plain text.
 * Headings start with "#", list items with "- ", table cells are separated by
 * " | ", and paragraphs by a blank line. Macro settings and images are left out,
 * but text inside macros (panels, code blocks, expands) is kept.
 */
export function storageToText(storage) {
  let text = String(storage ?? '');
  if (!text.trim()) return '';

  // Code and other plain-text macro bodies sit in CDATA. Keep their text, and
  // escape < and > in it so the tag stripping below leaves it alone.
  text = text.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, (_, inner) =>
    inner.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  );

  // Macro settings (such as a code block's language) and task status words aren't content.
  text = text.replace(/<ac:parameter\b[^>]*>[\s\S]*?<\/ac:parameter>/gi, '');
  text = text.replace(/<ac:task-status\b[^>]*>[\s\S]*?<\/ac:task-status>/gi, '');

  // Dates are an empty tag holding the date in an attribute, and a link to
  // another page with no link text shows that page's title.
  text = text.replace(/<time\b[^>]*datetime="([^"]*)"[^>]*\/?>/gi, ' $1 ');
  text = text.replace(/<ac:link\b[^>]*>\s*<ri:page\b[^>]*ri:content-title="([^"]*)"[^>]*\/>\s*<\/ac:link>/gi, ' $1 ');

  // Each table row becomes one line, with its cells separated by " | ".
  text = text.replace(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi, (_, row) => {
    const cells = [...row.matchAll(/<t([dh])\b[^>]*>([\s\S]*?)<\/t\1>/gi)].map((cell) =>
      escapeText(storageToText(cell[2]).replace(/\s*\n+\s*/g, ' '))
    );
    return `${cells.join(' | ')}\n`;
  });

  // The newer editor wraps list item text in <p>, which would put the "- " on a line of its own.
  text = text.replace(/(<li\b[^>]*>)\s*<p\b[^>]*>/gi, '$1').replace(/<\/p>\s*(<\/li>)/gi, '$1');

  // Headings and list items.
  text = text.replace(/<h([1-6])\b[^>]*>/gi, (_, level) => `\n\n${'#'.repeat(Number(level))} `);
  text = text.replace(/<(li|ac:task)\b[^>]*>/gi, '\n- ');
  text = text.replace(/<br\b[^>]*\/?>/gi, '\n');

  // Other blocks start and end on their own lines.
  text = text.replace(/<\/?(p|div|tr|table|tbody|thead|ul|ol|blockquote|pre|h[1-6]|ac:task-list|ac:rich-text-body|ac:structured-macro)\b[^>]*>/gi, '\n\n');
  text = text.replace(/<\/(li|ac:task)>/gi, '');

  // Remove every remaining tag, then turn entities back into characters.
  text = text.replace(/<[^>]*>/g, '');
  text = decodeEntities(text);

  // Clean up spaces in each line and keep at most one blank line in a row.
  const lines = text.split('\n').map((line) => line.replace(/[ \t\u00a0]+/g, ' ').trim());
  return tidy(lines.join('\n'));
}

/** Escapes &, < and > so text can go back into markup and come out unchanged. */
function escapeText(text) {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/* ------------------------------------------------------------------ */
/* Shared helpers                                                      */
/* ------------------------------------------------------------------ */

/** Removes trailing spaces from lines, keeps at most one blank line in a row, and trims the ends. */
export function tidy(text) {
  return String(text ?? '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Shortens text to at most max characters, ending with "…" when cut.
 * Tries to cut at a space so words stay whole. Returns { text, cut }.
 */
export function trimText(text, max) {
  const value = String(text ?? '');
  if (value.length <= max) return { text: value, cut: false };
  const room = Math.max(0, max - 1);
  let end = room;
  const lastSpace = value.lastIndexOf(' ', room);
  if (lastSpace > room * 0.8) end = lastSpace;
  return { text: `${value.slice(0, end).trimEnd()}…`, cut: true };
}
