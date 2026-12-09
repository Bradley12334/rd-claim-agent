// Unit tests for src/lib/text.js. Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { adfToText, decodeEntities, storageToText, tidy, trimText } from '../src/lib/text.js';

const text = (t, marks) => ({ type: 'text', text: t, ...(marks ? { marks } : {}) });
const p = (...content) => ({ type: 'paragraph', content });
const doc = (...content) => ({ type: 'doc', version: 1, content });
const li = (...content) => ({ type: 'listItem', content });

test('adfToText keeps paragraphs apart and line breaks inside them', () => {
  const adf = doc(p(text('First line'), { type: 'hardBreak' }, text('second line')), p(text('Owner: Ellie Marsh')));
  assert.equal(adfToText(adf), 'First line\nsecond line\n\nOwner: Ellie Marsh');
});

test('adfToText ignores formatting marks but keeps the words', () => {
  const adf = doc(p(text('Accuracy was '), text('95.6%', [{ type: 'strong' }]), text(' at 14 ms.')));
  assert.equal(adfToText(adf), 'Accuracy was 95.6% at 14 ms.');
});

test('adfToText renders headings, lists and nested lists', () => {
  const adf = doc(
    { type: 'heading', attrs: { level: 2 }, content: [text('Approaches tried')] },
    {
      type: 'bulletList',
      content: [
        li(p(text('Rules: 79.2%'))),
        li(p(text('fastText: 88.1%')), { type: 'orderedList', content: [li(p(text('more data'))), li(p(text('no gain')))] }),
      ],
    }
  );
  assert.equal(adfToText(adf), '## Approaches tried\n\n- Rules: 79.2%\n- fastText: 88.1%\n  1. more data\n  2. no gain');
});

test('adfToText handles mentions, links, dates, status, code and tables', () => {
  const adf = doc(
    p(
      { type: 'mention', attrs: { id: 'abc', text: '@Priya Nair' } },
      text(' see '),
      { type: 'inlineCard', attrs: { url: 'https://example.com/report' } },
      text(' by '),
      { type: 'date', attrs: { timestamp: String(Date.UTC(2025, 2, 10)) } },
      text(' '),
      { type: 'status', attrs: { text: 'DONE', color: 'green' } }
    ),
    { type: 'codeBlock', attrs: { language: 'python' }, content: [text('print("hi")\nprint("bye")')] },
    {
      type: 'table',
      content: [
        { type: 'tableRow', content: [{ type: 'tableHeader', content: [p(text('Model'))] }, { type: 'tableHeader', content: [p(text('Accuracy'))] }] },
        { type: 'tableRow', content: [{ type: 'tableCell', content: [p(text('fastText'))] }, { type: 'tableCell', content: [p(text('88.1%'))] }] },
      ],
    },
    { type: 'rule' },
    { type: 'mediaSingle', content: [{ type: 'media', attrs: { id: 'x' } }] },
    { type: 'panel', attrs: { panelType: 'info' }, content: [p(text('Still open.'))] }
  );
  assert.equal(
    adfToText(adf),
    '@Priya Nair see https://example.com/report by 2025-03-10 DONE\n\nprint("hi")\nprint("bye")\n\nModel | Accuracy\nfastText | 88.1%\n\n---\n\nStill open.'
  );
});

test('adfToText copes with empty input and plain strings', () => {
  assert.equal(adfToText(null), '');
  assert.equal(adfToText(undefined), '');
  assert.equal(adfToText(doc()), '');
  assert.equal(adfToText(doc(p())), '');
  assert.equal(adfToText('  plain text from an older API  '), 'plain text from an older API');
  assert.equal(adfToText(p(text('a single node'))), 'a single node');
});

test('storageToText turns a design page into readable text', () => {
  const storage =
    '<h2>Context</h2><p>Bank feeds send merchant descriptions cut to 12 to 35 characters.</p>' +
    '<h2>Approaches tried</h2><ul><li>Rules plus a merchant lookup table: 79.2% accuracy.</li>' +
    '<li>Six-layer transformer: 96.3%, but 85 ms at p95. Too slow.</li></ul>' +
    '<h2>Result</h2><p>Both targets met for 39 of 41 banks.</p>';
  assert.equal(
    storageToText(storage),
    '## Context\n\nBank feeds send merchant descriptions cut to 12 to 35 characters.\n\n## Approaches tried\n\n' +
      '- Rules plus a merchant lookup table: 79.2% accuracy.\n- Six-layer transformer: 96.3%, but 85 ms at p95. Too slow.\n\n' +
      '## Result\n\nBoth targets met for 39 of 41 banks.'
  );
});

test('storageToText handles list items wrapped in paragraphs, numbered lists and line breaks', () => {
  const storage = '<ol><li><p>Plan the move</p></li><li><p>Run both clusters</p></li></ol><p>One<br/>Two</p>';
  assert.equal(storageToText(storage), '- Plan the move\n- Run both clusters\n\nOne\nTwo');
});

test('storageToText decodes entities and keeps code macro text', () => {
  const storage =
    '<p>R&amp;D costs &pound;45 an hour &ndash; roughly. Use &lt;tags&gt; &#163; &#xA3;</p>' +
    '<ac:structured-macro ac:name="code"><ac:parameter ac:name="language">python</ac:parameter>' +
    '<ac:plain-text-body><![CDATA[if a < b and b > c: print("x & y")]]></ac:plain-text-body></ac:structured-macro>';
  assert.equal(storageToText(storage), 'R&D costs £45 an hour – roughly. Use <tags> £ £\n\nif a < b and b > c: print("x & y")');
});

test('storageToText renders tables one row per line and keeps panel text', () => {
  const storage =
    '<table><tbody><tr><th><p>Approach</p></th><th><p>Accuracy</p></th></tr>' +
    '<tr><td><p>fastText</p></td><td><p>88.1%</p></td></tr></tbody></table>' +
    '<ac:structured-macro ac:name="info"><ac:parameter ac:name="title">Note</ac:parameter>' +
    '<ac:rich-text-body><p>Two banks still at 91%.</p></ac:rich-text-body></ac:structured-macro>' +
    '<p>See <ac:link><ri:page ri:content-title="Runbook: Kubernetes migration" /></ac:link> and <time datetime="2025-03-10" />.</p>';
  assert.equal(
    storageToText(storage),
    'Approach | Accuracy\nfastText | 88.1%\n\nTwo banks still at 91%.\n\nSee Runbook: Kubernetes migration and 2025-03-10 .'
  );
});

test('storageToText copes with empty input', () => {
  assert.equal(storageToText(''), '');
  assert.equal(storageToText(null), '');
  assert.equal(storageToText('<p></p><p> </p>'), '');
});

test('decodeEntities leaves unknown entities alone', () => {
  assert.equal(decodeEntities('&amp;&unknown;&#65;'), '&&unknown;A');
});

test('trimText shortens long text at a space and marks the cut', () => {
  assert.deepEqual(trimText('short', 10), { text: 'short', cut: false });
  const long = 'word '.repeat(300).trim(); // 1,499 characters
  const result = trimText(long, 1000);
  assert.equal(result.cut, true);
  assert.ok(result.text.length <= 1000, `length ${result.text.length}`);
  assert.ok(result.text.endsWith('word…'));
  assert.equal(trimText('x'.repeat(50), 10).text, `${'x'.repeat(9)}…`);
});

test('tidy keeps at most one blank line and trims the ends', () => {
  assert.equal(tidy('\n\na  \n\n\n\nb\r\nc\n\n'), 'a\n\nb\nc');
});
