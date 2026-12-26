import React from 'react';
import { lowlight } from 'lowlight';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import FileDiff from '../FileDiff';
import { DiffWorkspaceContext } from '../DiffWorkspace';
import {
  displayPath,
  highlightHunks,
  pathPieces,
  shortenPaths,
  splitHastLines,
} from '../diffHighlight';
import type { HastNode } from '../diffHighlight';

/* The card lives in the chat package and reads its worktree from the shared context. */
const renderCard = (ui: React.ReactElement) =>
  render(
    <DiffWorkspaceContext.Provider value="/home/alex/projects/app">{ui}</DiffWorkspaceContext.Provider>,
  );

afterEach(cleanup);

const span = (cls: string, ...children: HastNode[]): HastNode => ({
  type: 'element',
  tagName: 'span',
  properties: { className: [cls] },
  children,
});
const text = (value: string): HastNode => ({ type: 'text', value });

describe('splitHastLines', () => {
  test('cuts a tree at its newlines and reopens a span that crosses one', () => {
    const lines = splitHastLines([
      text('a '),
      span('hljs-comment', text('/* one\ntwo */')),
      text(' b\nc'),
    ]);
    expect(lines).toEqual([
      [text('a '), span('hljs-comment', text('/* one'))],
      [span('hljs-comment', text('two */')), text(' b')],
      [text('c')],
    ]);
  });

  test('keeps empty lines as empty lists', () => {
    expect(splitHastLines([text('a\n\nb')])).toEqual([[text('a')], [], [text('b')]]);
  });
});

const hunk = {
  oldStart: 1,
  oldLines: 3,
  newStart: 1,
  newLines: 3,
  lines: [
    { op: 'context' as const, old: 1, new: 1, text: 'const a = 1;' },
    { op: 'del' as const, old: 2, new: null, text: "const b = 'x';" },
    { op: 'add' as const, old: null, new: 2, text: 'let b = 2;' },
    { op: 'context' as const, old: 3, new: 3, text: '/* c' },
    { op: 'add' as const, old: null, new: 4, text: 'still a comment */' },
  ],
};

describe('highlightHunks', () => {
  const mod = { lowlight } as unknown as Parameters<typeof highlightHunks>[0];

  test('every line gets tokens from its own side, a comment spanning lines included', () => {
    const tokens = highlightHunks(mod, [hunk], 'javascript');
    expect(tokens).not.toBeNull();
    const html = (nodes: React.ReactNode[]) => {
      const { container } = render(<div>{nodes}</div>);
      const out = container.innerHTML;
      cleanup();
      return out;
    };
    const lines = tokens![0].map(html);
    expect(lines).toHaveLength(hunk.lines.length);
    expect(lines[0]).toContain('hljs-keyword');
    expect(lines[1]).toContain('hljs-string');
    expect(lines[2]).toContain('hljs-keyword');
    expect(lines[4]).toContain('hljs-comment');
  });

  test('a language with no grammar, or plain text, is not highlighted', () => {
    expect(highlightHunks(mod, [hunk], 'plaintext')).toBeNull();
    expect(highlightHunks(mod, [hunk], 'no-such-language')).toBeNull();
  });
});

describe('displayPath', () => {
  const root = '/home/alex/projects/app';
  test('a path in the worktree is shown relative to it', () => {
    expect(displayPath(`${root}/internal/web/static/style.css`, root)).toEqual({
      text: 'internal/web/static/style.css',
      outside: false,
    });
    expect(displayPath(`${root}/x.ts`, `${root}/`)).toEqual({ text: 'x.ts', outside: false });
  });

  test('a path outside it is its folder and name, marked outside', () => {
    expect(displayPath('/home/alex/.cache/s-1/tmp/spill/touch-debug.js', root)).toEqual({
      text: 'spill/touch-debug.js',
      outside: true,
    });
    // A sibling folder that shares the root's prefix is outside too.
    expect(displayPath('/home/alex/projects/app2/a.ts', root).outside).toBe(true);
  });

  test('a relative path, or no worktree, stays as given', () => {
    expect(displayPath('notes.txt', root)).toEqual({ text: 'notes.txt', outside: false });
    expect(displayPath('/abs/a.ts', undefined)).toEqual({ text: '/abs/a.ts', outside: false });
  });
});

describe('the diff card', () => {
  const edit = (path: string) => ({ path, created: true, truncated: false, hunks: [hunk] });

  test('shows the worktree-relative path, the full one in its title, and highlights by extension', async () => {
    renderCard(<FileDiff edit={edit('/home/alex/projects/app/src/a.js')} />);
    expect(screen.getByTestId('file-diff-path')).toHaveTextContent('src/a.js');
    expect(screen.getByTestId('file-diff-header')).toHaveAttribute(
      'title',
      '/home/alex/projects/app/src/a.js',
    );
    expect(screen.queryByTestId('file-diff-outside')).toBeNull();
    const table = screen.getByTestId('file-diff-scroll').querySelector('table')!;
    expect(table).toHaveAttribute('data-lang', 'javascript');
    await waitFor(() => expect(table.querySelector('.hljs-keyword')).not.toBeNull());
    const first = screen.getAllByTestId('file-diff-text')[0];
    expect(first).toHaveTextContent('const a = 1;');
  });

  test('a file outside the worktree is shown short and marked', () => {
    renderCard(<FileDiff edit={edit('/home/alex/.cache/s-1/tmp/spill/touch-debug.js')} />);
    const header = screen.getByTestId('file-diff-header');
    expect(within(header).getByTestId('file-diff-path')).toHaveTextContent('spill/touch-debug.js');
    expect(within(header).getByTestId('file-diff-outside')).toBeInTheDocument();
    expect(header).toHaveAttribute('title', '/home/alex/.cache/s-1/tmp/spill/touch-debug.js');
  });
});

describe('shortenPaths', () => {
  const root = '/home/alex/work/site';

  it('names each path in a sentence as the diff card headers do', () => {
    expect(
      shortenPaths(
        `beyond the ask: wrote ${root}/web/app.js; wrote /home/alex/.cache/gc/s-1/tmp/spill/scroll-check.js outside the worktree.`,
        root,
      ),
    ).toBe('beyond the ask: wrote web/app.js; wrote …/spill/scroll-check.js outside the worktree.');
  });

  it('shortens a long path without a worktree too, and leaves a short one or a word alone', () => {
    expect(shortenPaths('wrote /home/alex/.cache/x.js.', undefined)).toBe('wrote …/.cache/x.js.');
    expect(shortenPaths('see /tmp/a.js and and/or', root)).toBe('see /tmp/a.js and and/or');
  });

  it('cuts a sentence into prose and paths', () => {
    expect(pathPieces('wrote /a/b/c.js; done')).toEqual([
      { text: 'wrote ', path: false },
      { text: '/a/b/c.js', path: true },
      { text: '; done', path: false },
    ]);
  });
});
