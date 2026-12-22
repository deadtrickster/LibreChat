import React from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type {
  LetibotDiffLineContract,
  LetibotFileDiffContract,
  LetibotHunkContract,
} from 'librechat-data-provider';

const mockCopy = jest.fn<boolean, [text: string, options?: { format?: string }]>();
jest.mock(
  'copy-to-clipboard',
  () =>
    (...args: unknown[]) =>
      mockCopy(...(args as Parameters<typeof mockCopy>)),
);

import DiffCard, { COLLAPSED_LINES, LetibotDiffRevealProvider, unifiedDiffText } from '../DiffCard';
import FilesCard from '../FilesCard';

const PATH = 'packages/client/src/components/Chat/Messages/Content/LetibotMessage.tsx';

const line = (
  op: 'context' | 'add' | 'del',
  at: number,
  text: string,
): LetibotDiffLineContract => ({
  op,
  old: op === 'add' ? null : at,
  new: op === 'del' ? null : at,
  text,
});

/** A hunk of `count` unchanged lines starting at file line `from`. */
const contextHunk = (from: number, count: number): LetibotHunkContract => ({
  old_start: from,
  old_lines: count,
  new_start: from,
  new_lines: count,
  lines: Array.from({ length: count }, (_, i) => line('context', from + i, `line ${from + i}`)),
});

const edit = (over: Partial<LetibotFileDiffContract> = {}): LetibotFileDiffContract => ({
  path: PATH,
  created: false,
  added: 2,
  removed: 1,
  truncated: false,
  note: '',
  hunks: [
    {
      old_start: 10,
      old_lines: 3,
      new_start: 10,
      new_lines: 4,
      lines: [
        line('context', 10, 'const a = 1;'),
        line('del', 11, 'const b = 2;'),
        line('add', 11, 'const b = 3;'),
        line('add', 12, 'const b2 = 3;'),
        { op: 'context', old: 12, new: 13, text: 'const c = 4;' },
      ],
    },
    contextHunk(40, 1),
  ],
  ...over,
});

/** A diff too long to show at once: 30 lines in two hunks, the first with 20. */
const longEdit = (): LetibotFileDiffContract =>
  edit({ hunks: [contextHunk(1, 20), contextHunk(60, 10)], added: 0, removed: 0 });

const guttersOf = (row: HTMLElement) =>
  within(row)
    .getAllByTestId('letibot-diff-gutter')
    .map((gutter) => gutter.textContent);

const opsOf = () =>
  screen.getAllByTestId('letibot-diff-line').map((row) => row.getAttribute('data-op'));

describe('DiffCard', () => {
  test('draws the diff with two gutters, a marker and the text, every hunk under its header', () => {
    render(<DiffCard edit={edit()} />);
    const card = screen.getByTestId('letibot-diff');
    expect(card).toHaveAttribute('data-file-path', PATH);
    expect(card).toHaveAttribute('data-open', 'true');
    expect(card).toHaveAttribute('data-applied', 'true');
    expect(screen.getAllByTestId('letibot-diff-hunk').map((hunk) => hunk.textContent)).toEqual([
      '@@ -10,3 +10,4 @@',
      '@@ -40,1 +40,1 @@',
    ]);

    const rows = screen.getAllByTestId('letibot-diff-line');
    expect(opsOf()).toEqual(['context', 'del', 'add', 'add', 'context', 'context']);
    expect(rows.map((row) => guttersOf(row))).toEqual([
      ['10', '10'],
      ['11', ''],
      ['', '11'],
      ['', '12'],
      ['12', '13'],
      ['40', '40'],
    ]);
    expect(rows.map((row) => within(row).getByTestId('letibot-diff-text').textContent)).toEqual([
      'const a = 1;',
      'const b = 2;',
      'const b = 3;',
      'const b2 = 3;',
      'const c = 4;',
      'line 40',
    ]);
    expect(within(rows[1]).getByTestId('letibot-diff-marker')).toHaveTextContent('-');
    expect(within(rows[2]).getByTestId('letibot-diff-marker')).toHaveTextContent('+');
    expect(within(rows[0]).getByTestId('letibot-diff-marker')).toHaveTextContent('');
    // Code is laid out left to right whatever the reader's language.
    expect(screen.getByTestId('letibot-diff-body')).toHaveAttribute('dir', 'ltr');
    expect(screen.getByTestId('letibot-diff-scroll')).toHaveAccessibleName(`Diff of ${PATH}`);
  });

  test('a created file reads from line 0 on the old side, as diff -u prints it', () => {
    render(
      <DiffCard
        edit={edit({
          path: 'notes.md',
          created: true,
          added: 2,
          removed: 0,
          hunks: [
            {
              old_start: 0,
              old_lines: 0,
              new_start: 1,
              new_lines: 2,
              lines: [line('add', 1, '# Notes'), line('add', 2, '')],
            },
          ],
        })}
      />,
    );
    expect(screen.getByTestId('letibot-diff-hunk')).toHaveTextContent('@@ -0,0 +1,2 @@');
    expect(opsOf()).toEqual(['add', 'add']);
    expect(screen.getAllByTestId('letibot-diff-line').map((row) => guttersOf(row))).toEqual([
      ['', '1'],
      ['', '2'],
    ]);
  });

  test(`a diff past ${COLLAPSED_LINES} lines is cut at a line, and the rest waits behind "Show all"`, () => {
    render(<DiffCard edit={longEdit()} />);
    expect(screen.getAllByTestId('letibot-diff-line')).toHaveLength(COLLAPSED_LINES);
    // The cut falls inside the first hunk: its header shows, the second hunk's does not yet.
    expect(screen.getAllByTestId('letibot-diff-hunk')).toHaveLength(1);
    expect(screen.queryByText('line 60')).toBeNull();
    expect(screen.getByTestId('letibot-diff-show-all')).toHaveTextContent('Show all 30 lines');

    fireEvent.click(screen.getByTestId('letibot-diff-show-all'));
    expect(screen.getAllByTestId('letibot-diff-line')).toHaveLength(30);
    expect(screen.getAllByTestId('letibot-diff-hunk')).toHaveLength(2);
    expect(screen.getByText('line 69')).toBeInTheDocument();
    expect(screen.queryByTestId('letibot-diff-show-all')).toBeNull();
  });

  test('a diff that fits has no "show all" control', () => {
    render(<DiffCard edit={edit({ hunks: [contextHunk(1, COLLAPSED_LINES)] })} />);
    expect(screen.getAllByTestId('letibot-diff-line')).toHaveLength(COLLAPSED_LINES);
    expect(screen.queryByTestId('letibot-diff-show-all')).toBeNull();
  });

  test('the header is a button that folds the whole diff away and back', () => {
    render(<DiffCard edit={edit()} />);
    const header = screen.getByTestId('letibot-diff-header');
    expect(header).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(header);
    expect(header).toHaveAttribute('aria-expanded', 'false');
    expect(header).not.toHaveAttribute('aria-controls');
    expect(screen.getByTestId('letibot-diff')).toHaveAttribute('data-open', 'false');
    expect(screen.queryByTestId('letibot-diff-body')).toBeNull();
    fireEvent.click(header);
    expect(header).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByTestId('letibot-diff-body')).toBeInTheDocument();
  });

  test('the header keeps the file name, truncates the folders and titles the whole path', () => {
    render(<DiffCard edit={edit()} />);
    const header = screen.getByTestId('letibot-diff-header');
    expect(header).toHaveAttribute('title', PATH);
    expect(within(header).getByTestId('letibot-diff-name')).toHaveTextContent('LetibotMessage.tsx');
    expect(within(header).getByTestId('letibot-diff-dir')).toHaveTextContent(
      'packages/client/src/components/Chat/Messages/Content/',
    );
    expect(screen.getByTestId('letibot-diff')).not.toHaveAttribute('data-created', 'true');
    expect(screen.queryByText('new file')).toBeNull();
  });

  test('a created file is badged and a bare file name has no folder part', () => {
    render(<DiffCard edit={edit({ path: 'notes.md', created: true, added: 3, removed: 0 })} />);
    const header = screen.getByTestId('letibot-diff-header');
    expect(screen.getByTestId('letibot-diff')).toHaveAttribute('data-created', 'true');
    expect(within(header).getByText('new file')).toBeInTheDocument();
    expect(within(header).getByTestId('letibot-diff-dir')).toHaveTextContent('');
    expect(within(header).getByTestId('letibot-diff-name')).toHaveTextContent('notes.md');
  });

  test('the counts read +N and -M, and say the same to a screen reader', () => {
    render(<DiffCard edit={edit()} />);
    const counts = screen.getByTestId('letibot-diff-counts');
    expect(within(counts).getByTestId('letibot-diff-counts-added')).toHaveTextContent('+2');
    expect(within(counts).getByTestId('letibot-diff-counts-removed')).toHaveTextContent('-1');
    expect(counts).toHaveAccessibleName('2 added, 1 removed');
  });

  test('a truncated diff says so above its lines', () => {
    render(<DiffCard edit={edit({ truncated: true })} />);
    const body = screen.getByTestId('letibot-diff-body');
    const note = screen.getByTestId('letibot-diff-truncated');
    expect(note).toHaveTextContent('Diff truncated - open the file to see all');
    expect(body.firstElementChild).toBe(note);
    expect(body.lastElementChild).toBe(screen.getByTestId('letibot-diff-scroll'));
  });

  test('a change the head did not apply says so above the diff, and its counts are a proposal', () => {
    render(<DiffCard edit={edit({ note: 'old text not found in the file' })} />);
    const card = screen.getByTestId('letibot-diff');
    expect(card).toHaveAttribute('data-applied', 'false');
    const note = screen.getByTestId('letibot-diff-note');
    expect(note).toHaveTextContent('Not applied: old text not found in the file');
    expect(note).toHaveAttribute('role', 'note');
    expect(screen.getByTestId('letibot-diff-body').firstElementChild).toBe(note);
    expect(screen.getByTestId('letibot-diff-counts')).toHaveAccessibleName(
      '2 added, 1 removed, not applied',
    );
  });

  test('a diff with nothing to draw has an empty state and no note', () => {
    render(<DiffCard edit={edit({ hunks: [] })} />);
    expect(screen.queryByTestId('letibot-diff-truncated')).toBeNull();
    expect(screen.queryByTestId('letibot-diff-scroll')).toBeNull();
    expect(screen.getByTestId('letibot-diff-empty')).toHaveTextContent('No line changes to show');
  });

  test('the copy button copies the whole unified diff, folded or not, and says it did', () => {
    jest.useFakeTimers();
    mockCopy.mockReturnValue(true);
    render(<DiffCard edit={edit()} />);
    const button = screen.getByTestId('letibot-diff-copy');
    expect(button).toHaveAttribute('aria-label', 'Copy diff');
    fireEvent.click(button);
    expect(mockCopy).toHaveBeenCalledWith(
      [
        `--- a/${PATH}`,
        `+++ b/${PATH}`,
        '@@ -10,3 +10,4 @@',
        ' const a = 1;',
        '-const b = 2;',
        '+const b = 3;',
        '+const b2 = 3;',
        ' const c = 4;',
        '@@ -40,1 +40,1 @@',
        ' line 40',
      ].join('\n'),
      { format: 'text/plain' },
    );
    expect(button).toHaveAttribute('aria-label', 'Copied');
    act(() => jest.advanceTimersByTime(2100));
    expect(button).toHaveAttribute('aria-label', 'Copy diff');
    jest.useRealTimers();
  });

  test('a folded diff still copies every line, and a created file copies as written from nothing', () => {
    mockCopy.mockReturnValue(true);
    render(<DiffCard edit={longEdit()} />);
    fireEvent.click(screen.getByTestId('letibot-diff-copy'));
    expect(mockCopy.mock.calls[0][0].split('\n')).toHaveLength(2 + 2 + 30);
    cleanup();
    expect(unifiedDiffText(edit({ created: true }))).toContain('--- /dev/null');
  });
});

describe('FilesCard', () => {
  const files = {
    version: 1,
    files: [
      { path: PATH, added: 2, removed: 1, created: false },
      { path: 'notes.md', added: 3, removed: 0, created: true },
    ],
  };

  test('lists each file once with its counts and the new-file badge', () => {
    render(<FilesCard files={files} />);
    expect(screen.getByTestId('letibot-files')).toHaveTextContent('Files changed this turn');
    const rows = screen.getAllByTestId('letibot-file-row');
    expect(rows.map((row) => row.getAttribute('data-file-path'))).toEqual([PATH, 'notes.md']);
    expect(rows[0]).toHaveTextContent('+2');
    expect(rows[0]).toHaveTextContent('-1');
    expect(within(rows[0]).queryByText('new file')).toBeNull();
    expect(within(rows[1]).getByText('new file')).toBeInTheDocument();
    expect(within(rows[1]).getByTestId('letibot-file-counts-added')).toHaveTextContent('+3');
    expect(within(rows[1]).getByTestId('letibot-file-counts-removed')).toHaveTextContent('-0');
    expect(rows[0]).toHaveAttribute('title', PATH);
  });

  test('an empty summary draws nothing', () => {
    render(<FilesCard files={{ version: 1, files: [] }} />);
    expect(screen.queryByTestId('letibot-files')).toBeNull();
  });

  test('a row opens the last diff of its file, all of it, and moves focus to its header', () => {
    render(
      <LetibotDiffRevealProvider>
        <DiffCard edit={edit()} />
        <DiffCard edit={edit({ path: 'notes.md', created: true, hunks: [] })} />
        <DiffCard edit={longEdit()} />
        <FilesCard files={files} />
      </LetibotDiffRevealProvider>,
    );
    const cards = screen.getAllByTestId('letibot-diff');
    // The first and last cards share a path; the last is folded away, and cut while open.
    fireEvent.click(within(cards[2]).getByTestId('letibot-diff-header'));
    expect(cards[2]).toHaveAttribute('data-open', 'false');
    fireEvent.click(screen.getAllByTestId('letibot-file-row')[0]);
    expect(cards[2]).toHaveAttribute('data-open', 'true');
    expect(within(cards[2]).getAllByTestId('letibot-diff-line')).toHaveLength(30);
    expect(within(cards[2]).getByTestId('letibot-diff-header')).toHaveFocus();
    expect(within(cards[1]).getByTestId('letibot-diff-header')).not.toHaveFocus();
  });

  test('a file with no diff card in the message is a plain row, not a button that does nothing', () => {
    render(
      <LetibotDiffRevealProvider>
        <DiffCard edit={edit({ path: 'notes.md', created: true })} />
        <FilesCard files={files} />
      </LetibotDiffRevealProvider>,
    );
    const [listed, drawn] = screen.getAllByTestId('letibot-file-row');
    expect(listed.tagName).toBe('DIV');
    expect(within(listed).queryByRole('button')).toBeNull();
    expect(drawn.tagName).toBe('BUTTON');
  });
});
