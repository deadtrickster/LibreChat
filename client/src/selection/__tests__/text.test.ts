/**
 * Text spans (S6): a browser selection mapped onto the markdown source, re-anchored by its quote
 * and neighbours, and replaced in place.
 */
import type { TMessage } from 'librechat-data-provider';
import { SelectionEditError } from '../contract';
import {
  indexSource,
  locateRendered,
  makeTextDoc,
  refFromRange,
  resolveSpan,
  spanRef,
  textNameOf,
  textSelectable,
} from '../adapters/text';
import type { TextDoc } from '../adapters/text';
import { textFixture } from '../testkit/fixtures';

const container = { artifact: 'readme' };

const readme = (): TextDoc => {
  const { source, root } = textFixture('readme');
  return makeTextDoc(container, source, 'README', { root });
};

const quoteOf = (doc: TextDoc, ref: ReturnType<typeof spanRef>) => {
  const span = resolveSpan(doc, ref);
  return span ? doc.source.slice(span.start, span.end) : null;
};

/** A range over the `n`-th occurrence of `text` in the rendering's text nodes. */
function rangeOver(root: Element, text: string, n = 0): Range {
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  let all = '';
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    nodes.push(node as Text);
    all += node.textContent;
  }
  let at = -1;
  for (let i = 0; i <= n; i++) {
    at = all.indexOf(text, at + 1);
  }
  if (at < 0) {
    throw new Error(`no ${text}`);
  }
  const locate = (offset: number): [Text, number] => {
    let seen = 0;
    for (const node of nodes) {
      const length = node.textContent?.length ?? 0;
      if (offset <= seen + length) {
        return [node, offset - seen];
      }
      seen += length;
    }
    throw new Error('past the end');
  };
  const range = root.ownerDocument.createRange();
  range.setStart(...locate(at));
  range.setEnd(...locate(at + text.length));
  return range;
}

describe('the source index', () => {
  it('keeps the letters and digits a rendering shows, and where each came from', () => {
    const source = '1. **Bold** [link](https://x.org/y) ![alt](a.png) &amp; <br> done';
    const index = indexSource(source);
    expect(index.chars).toBe('boldlinkdone');
    expect(source[index.offsets[0]]).toBe('B');
    expect(source[index.offsets[4]]).toBe('l');
  });

  it('skips fence lines, table rules and reference definitions, but not code', () => {
    const source =
      '```js\nconst a = 1;\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n[x]: https://x.org';
    expect(indexSource(source).chars).toBe('consta1ab12');
  });
});

describe('locating a rendered selection in the source', () => {
  it('maps a selection across markup onto the source, with the markup stuck to its ends', () => {
    const { source } = textFixture('readme');
    const found = locateRendered(source, 'fastest way to start is the quickstart.')!;
    expect(source.slice(found.start, found.end)).toBe(
      '**fastest** way to start is the [quickstart](https://example.com/start).',
    );
  });

  it('keeps a selection inside a word to that word', () => {
    const source = 'Hello wonderful world';
    const found = locateRendered(source, 'onderf')!;
    expect(source.slice(found.start, found.end)).toBe('onderf');
  });

  it('tells repeated words apart by the text before them', () => {
    const source = 'one two\n\none two';
    const second = locateRendered(source, 'one', 'one two ')!;
    expect(second.start).toBe(9);
    const first = locateRendered(source, 'one', '')!;
    expect(first.start).toBe(0);
  });

  it('matches the ends on their own when chrome between them is not in the source', () => {
    const { source } = textFixture('readme');
    const rendered =
      'The fastest way to start is the quickstart.\nbashCopy code\nnpm ci\nnpm run dev';
    const found = locateRendered(source, rendered)!;
    expect(source.slice(found.start, found.end)).toMatch(/^The \*\*fastest\*\*[\s\S]*npm run dev$/);
  });

  it('finds nothing for words that are not there', () => {
    expect(locateRendered('alpha beta', 'gamma')).toBeNull();
    expect(locateRendered('alpha beta', '  ')).toBeNull();
  });
});

describe('a browser selection as a ref', () => {
  it('names the lines, quotes the source with its neighbours and keeps the offsets', () => {
    const doc = readme();
    const ref = refFromRange(doc, rangeOver(doc.root!, 'Clone the repository.'))!;
    expect(ref.path).toBe('span/L8-L8');
    expect(ref.selector).toMatchObject({
      type: 'TextQuoteSelector',
      exact: 'Clone the repository.',
    });
    expect(
      ref.selector?.type === 'TextQuoteSelector' && ref.selector.prefix?.endsWith('Install\n\n1. '),
    ).toBe(true);
    expect(ref.position).toEqual({
      type: 'TextPositionSelector',
      start: doc.source.indexOf('Clone'),
      end: doc.source.indexOf('Clone') + 'Clone the repository.'.length,
    });
  });

  it('spans lines when the selection does', () => {
    const doc = readme();
    const ref = refFromRange(doc, rangeOver(doc.root!, 'own machines.\nIt talks'))!;
    expect(ref.path).toBe('span/L3-L4');
    expect(quoteOf(doc, ref)).toBe('own machines.\nIt talks');
  });

  it('is nothing outside the rendering', () => {
    const doc = readme();
    const outside = document.createElement('p');
    outside.textContent = 'Atlas';
    document.body.appendChild(outside);
    const range = document.createRange();
    range.selectNodeContents(outside);
    expect(refFromRange(doc, range)).toBeNull();
  });
});

describe('text reanchor', () => {
  const quoted = (doc: TextDoc, text: string) => {
    const start = doc.source.indexOf(text);
    return spanRef(doc, start, start + text.length);
  };

  it('follows a span that moved down when text was added above it', () => {
    const doc = readme();
    const ref = quoted(doc, 'Every reply stays on your server.');
    const next = { ...doc, version: 2, source: `Intro line.\n\n${doc.source}` };
    const moved = textSelectable.reanchor(ref, doc, next);
    expect(moved).not.toBe('stale');
    expect(moved !== 'stale' && moved.path).toBe('span/L20-L20');
    expect(moved !== 'stale' && moved.version).toBe(2);
  });

  it('is stale when the quote changed underneath (S6: changed - reselect?)', () => {
    const doc = readme();
    const ref = quoted(doc, 'Clone the repository.');
    const next = { ...doc, version: 2, source: doc.source.replace('Clone the', 'Fork the') };
    expect(textSelectable.reanchor(ref, doc, next)).toBe('stale');
  });

  it('is stale when the quote now stands in two places neither of which is its own', () => {
    const doc = makeTextDoc(container, 'intro\n\nFix this.\n\nend', 'x');
    const ref = quoted(doc, 'Fix this.');
    const next = { ...doc, version: 2, source: 'Fix this.\n\nFix this.' };
    expect(textSelectable.reanchor(ref, doc, next)).toBe('stale');
    /* With its neighbours intact one of two copies is still its own. */
    const kept = { ...doc, version: 2, source: 'Fix this.\n\nintro\n\nFix this.\n\nend' };
    const moved = textSelectable.reanchor(ref, doc, kept);
    expect(moved !== 'stale' && moved.path).toBe('span/L5-L5');
  });
});

describe('text apply', () => {
  it('replaces a span and only that span (S6)', () => {
    const doc = readme();
    const start = doc.source.indexOf('Atlas is');
    const end = doc.source.indexOf('hosted ones.') + 'hosted ones.'.length;
    const ref = spanRef(doc, start, end);
    const { doc: next, changed } = textSelectable.apply!(doc, [
      {
        op: 'replace',
        path: ref.path,
        args: { text: 'Atlas is a self-hosted chat app.', selector: ref.selector },
      },
    ]);
    expect(next.version).toBe(2);
    expect(changed).toEqual(['span/L3-L3']);
    expect(next.source).toBe(
      doc.source.slice(0, start) + 'Atlas is a self-hosted chat app.' + doc.source.slice(end),
    );
  });

  it('applies several edits at once, later ones first', () => {
    const doc = makeTextDoc(container, 'a\n\nb\n\nc', 'x');
    const span = (text: string) => {
      const at = doc.source.indexOf(text);
      return spanRef(doc, at, at + 1);
    };
    const { doc: next, changed } = textSelectable.apply!(
      doc,
      ['a', 'c'].map((text) => ({
        op: 'replace' as const,
        path: span(text).path,
        args: {
          text: `${text.toUpperCase()}\n${text.toUpperCase()}`,
          selector: span(text).selector,
        },
      })),
    );
    expect(next.source).toBe('A\nA\n\nb\n\nC\nC');
    expect(changed).toEqual(['span/L1-L2', 'span/L6-L7']);
  });

  it('replaces whole lines when an edit names only a path', () => {
    const doc = makeTextDoc(container, 'a\nb\nc', 'x');
    const { doc: next } = textSelectable.apply!(doc, [
      { op: 'replace', path: 'span/L2-L2', args: { text: 'B' } },
    ]);
    expect(next.source).toBe('a\nB\nc');
  });

  it('refuses another op, a stale span, missing text and overlapping edits', () => {
    const doc = readme();
    const ref = spanRef(doc, 0, 7);
    const code = (fn: () => unknown) => {
      try {
        fn();
      } catch (error) {
        expect(error).toBeInstanceOf(SelectionEditError);
        return (error as SelectionEditError).code;
      }
      return 'none';
    };
    expect(
      code(() =>
        textSelectable.apply!(doc, [{ op: 'relabel', path: ref.path, args: { text: 'x' } }]),
      ),
    ).toBe('op');
    expect(code(() => textSelectable.apply!(doc, [{ op: 'replace', path: ref.path }]))).toBe(
      'args',
    );
    expect(
      code(() =>
        textSelectable.apply!(doc, [
          {
            op: 'replace',
            path: 'span/L1-L1',
            args: { text: 'x', selector: { ...ref.selector!, exact: 'gone text' } },
          },
        ]),
      ),
    ).toBe('stale');
    expect(
      code(() =>
        textSelectable.apply!(doc, [
          { op: 'replace', path: 'span/L1-L3', args: { text: 'x' } },
          { op: 'replace', path: 'span/L3-L3', args: { text: 'y' } },
        ]),
      ),
    ).toBe('args');
  });
});

describe('text describe and chips', () => {
  it('describes a span by its words and lines, with the lines on `source`', () => {
    const doc = readme();
    const start = doc.source.indexOf('Atlas is');
    const ref = spanRef(doc, start, doc.source.indexOf('hosted ones.') + 12);
    const described = textSelectable.describe(doc, ref, 'source');
    expect(described).toMatchObject({ kind: 'span', detail: '(lines 3-4)' });
    expect(described.label).toBe('Atlas is a chat app that runs on your own machines. It…');
    expect(described.excerpt).toEqual([
      [3, 'Atlas is a chat app that runs on your own machines.'],
      [4, 'It talks to local models and to hosted ones.'],
    ]);
  });

  it('reads `lines 3-4` or `line 8` on the chip', () => {
    const entry = (path: string) => ({
      ref: { type: 'text', container, version: 1, path },
      kind: 'span' as const,
      label: '',
    });
    expect(textSelectable.chip!([entry('span/L3-L4')])).toBe('lines 3-4');
    expect(textSelectable.chip!([entry('span/L8-L8')])).toBe('line 8');
    expect(textSelectable.chip!([entry('span/L1-L1'), entry('span/L8-L8')])).toBeNull();
  });

  it('names a reply by its first heading', () => {
    expect(textNameOf('Intro\n\n## Setup steps\n\ntext')).toBe('Setup steps');
    expect(textNameOf('no heading')).toBe('message');
  });

  it('loads a reply part from the conversation', () => {
    const messages = [
      {
        messageId: 'm1',
        content: [{ type: 'text', text: '# Notes\n\nhello' }],
      } as unknown as TMessage,
    ];
    const doc = textSelectable.fromMessages!({ message: 'm1', part: 0 }, messages);
    expect(doc).toMatchObject({ name: 'Notes', source: '# Notes\n\nhello' });
    expect(textSelectable.fromMessages!({ artifact: 'x' }, messages)).toBeNull();
  });

  it('loads an artifact that is off screen from the message that holds it', () => {
    const text = [
      'Here it is.',
      '',
      ':::artifact{identifier="readme" type="text/markdown" title="README"}',
      '````markdown',
      '# Atlas',
      '',
      'Body.',
      '````',
      ':::',
    ].join('\n');
    const messages = [
      { messageId: 'M-9', content: [{ type: 'text', text }] } as unknown as TMessage,
    ];
    const doc = textSelectable.fromMessages!(
      { artifact: 'readme_text/markdown_readme_m-9' },
      messages,
    );
    expect(doc).toMatchObject({ name: 'README', source: '# Atlas\n\nBody.' });
  });
});
