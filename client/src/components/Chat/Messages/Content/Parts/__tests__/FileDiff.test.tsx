import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import FileDiff, {
  COLLAPSED_LINES,
  editCounts,
  fileDiffFromContract,
  fileEditsFromParsed,
  fileEditsFromPart,
  gitDiffText,
  splitPath,
} from '../FileDiff';

const mockCopy = jest.fn<boolean, [text: string, options?: { format?: string }]>();
jest.mock(
  'copy-to-clipboard',
  () =>
    (...args: unknown[]) =>
      mockCopy(...(args as Parameters<typeof mockCopy>)),
);

afterEach(cleanup);

const PATH = 'packages/client/src/components/Chat/Messages/Content/Part.tsx';

const line = (op: 'context' | 'add' | 'del', at: number, text: string) => ({
  op,
  old: op === 'add' ? null : at,
  new: op === 'del' ? null : at,
  text,
});

/** A hunk of `count` unchanged lines starting at file line `from`. */
const contextHunk = (from: number, count: number) => ({
  oldStart: from,
  oldLines: count,
  newStart: from,
  newLines: count,
  lines: Array.from({ length: count }, (_, index) =>
    line('context', from + index, `line ${from + index}`),
  ),
});

const edit = (over: Partial<Parameters<typeof FileDiff>[0]['edit']> = {}) => ({
  path: PATH,
  created: false,
  added: 2,
  removed: 1,
  truncated: false,
  hunks: [
    {
      oldStart: 10,
      oldLines: 2,
      newStart: 10,
      newLines: 3,
      lines: [
        line('context', 10, 'const a = 1;'),
        line('del', 11, 'const b = 2;'),
        { op: 'add' as const, old: null, new: 11, text: 'const b = 3;' },
        { op: 'add' as const, old: null, new: 12, text: 'const c = 4;' },
      ],
    },
  ],
  ...over,
});

const rows = () => screen.queryAllByTestId('file-diff-line');

describe('FileDiff', () => {
  it('names the file, keeping the name whole and the folders truncatable', () => {
    render(<FileDiff edit={edit()} />);
    expect(screen.getByTestId('file-diff-dir')).toHaveTextContent(
      'packages/client/src/components/Chat/Messages/Content/',
    );
    expect(screen.getByTestId('file-diff-name')).toHaveTextContent('Part.tsx');
    expect(screen.getByTestId('file-diff-header')).toHaveAttribute('title', PATH);
  });

  it('counts the change, in ink and for a screen reader', () => {
    render(<FileDiff edit={edit()} />);
    expect(screen.getByTestId('file-diff-added')).toHaveTextContent('+2');
    expect(screen.getByTestId('file-diff-removed')).toHaveTextContent('-1');
    expect(screen.getByTestId('file-diff-counts')).toHaveAccessibleName('2 added, 1 removed');
    // The ink says it twice over; one announcement is enough.
    expect(screen.getByTestId('file-diff-added')).toHaveAttribute('aria-hidden', 'true');
  });

  it('counts from the lines when the caller gives no counts', () => {
    expect(editCounts(edit({ added: undefined, removed: undefined }))).toEqual({
      added: 2,
      removed: 1,
    });
  });

  it('marks a new file and says the diff is against nothing', () => {
    render(<FileDiff edit={edit({ created: true })} />);
    expect(screen.getByTestId('file-diff-new')).toHaveTextContent('new file');
    expect(gitDiffText(edit({ created: true })).split('\n')[0]).toBe('--- /dev/null');
    expect(gitDiffText(edit()).split('\n')[0]).toBe(`--- a/${PATH}`);
  });

  it('is open by default and closes on its header', () => {
    render(<FileDiff edit={edit()} />);
    expect(screen.getByTestId('file-diff')).toHaveAttribute('data-open', 'true');
    expect(rows()).toHaveLength(4);
    expect(screen.getByTestId('file-diff-header')).toHaveAttribute('aria-expanded', 'true');

    fireEvent.click(screen.getByTestId('file-diff-header'));
    expect(screen.getByTestId('file-diff')).toHaveAttribute('data-open', 'false');
    expect(screen.queryByTestId('file-diff-body')).toBeNull();
    expect(screen.getByTestId('file-diff-header')).toHaveAttribute('aria-expanded', 'false');
  });

  it('keeps the counts on a closed card, where the header is the only claim left', () => {
    const long = edit({ hunks: [contextHunk(1, COLLAPSED_LINES + 5)] });
    render(<FileDiff edit={long} />);
    fireEvent.click(screen.getByTestId('file-diff-header'));
    expect(screen.getByTestId('file-diff-added')).toHaveTextContent('+2');
    expect(screen.queryByTestId('file-diff-show-all')).toBeNull();
  });

  it('draws the unified diff with both gutters and its markers', () => {
    render(<FileDiff edit={edit()} />);
    expect(screen.getByTestId('file-diff-hunk')).toHaveTextContent('@@ -10,2 +10,3 @@');
    expect(rows().map((row) => row.getAttribute('data-op'))).toEqual([
      'context',
      'del',
      'add',
      'add',
    ]);
    const first = rows()[1];
    const gutters = within(first).getAllByTestId('file-diff-gutter');
    expect(gutters.map((cell) => cell.textContent)).toEqual(['11', '']);
    expect(gutters.map((cell) => cell.getAttribute('data-side'))).toEqual(['old', 'new']);
    expect(within(rows()[2]).getAllByTestId('file-diff-gutter')[1]).toHaveTextContent('11');
    expect(rows()[0].className).not.toContain('bg-status-');
    // The bands are the sheet's, drawn per `data-op`: no row carries a palette utility of its own.
    for (const row of rows()) {
      expect(row.className).not.toMatch(/bg-/);
    }
    const sheet = fs.readFileSync(
      path.resolve(__dirname, '../../../../../../style.css'),
      'utf8',
    );
    expect(sheet).toContain(
      ".file-diff-code tr[data-op='add'] {\n  background-color: var(--add-bg);",
    );
    expect(sheet).toContain(
      ".file-diff-code tr[data-op='del'] {\n  background-color: var(--del-bg);",
    );
  });

  it('keeps a long diff behind its control and opens it on demand', () => {
    const long = contextHunk(1, COLLAPSED_LINES + 5);
    render(<FileDiff edit={edit({ added: 0, removed: 0, hunks: [long, contextHunk(100, 3)] })} />);
    expect(rows()).toHaveLength(COLLAPSED_LINES);
    const showAll = screen.getByTestId('file-diff-show-all');
    expect(showAll).toHaveTextContent(`Show all ${COLLAPSED_LINES + 8} lines`);

    fireEvent.click(showAll);
    expect(rows()).toHaveLength(COLLAPSED_LINES + 8);
    expect(screen.queryByTestId('file-diff-show-all')).toBeNull();
  });

  it('puts the diff on the clipboard as git prints it', () => {
    const change = edit();
    render(<FileDiff edit={change} />);
    fireEvent.click(screen.getByTestId('file-diff-copy'));
    expect(mockCopy).toHaveBeenCalledWith(gitDiffText(change), { format: 'text/plain' });
    expect(mockCopy.mock.calls[0][0]).toBe(
      [
        `--- a/${PATH}`,
        `+++ b/${PATH}`,
        '@@ -10,2 +10,3 @@',
        ' const a = 1;',
        '-const b = 2;',
        '+const b = 3;',
        '+const c = 4;',
      ].join('\n'),
    );
  });

  it('says when the change was only proposed', () => {
    const proposed = edit({ note: 'old text not found in the file; nothing was written' });
    render(<FileDiff edit={proposed} />);
    expect(screen.getByTestId('file-diff')).toHaveAttribute('data-applied', 'false');
    const note = screen.getByTestId('file-diff-note');
    expect(note).toHaveTextContent('Not applied:');
    expect(note).toHaveTextContent('old text not found in the file');
    expect(screen.getByTestId('file-diff-counts')).toHaveAccessibleName(
      /Proposed: 2 added, 1 removed/,
    );
  });

  it('says when the diff itself is a cut', () => {
    render(<FileDiff edit={edit({ truncated: true })} />);
    expect(screen.getByTestId('file-diff-truncated')).toHaveTextContent(/Diff truncated/);
  });

  it('says so when a call changed no lines', () => {
    render(<FileDiff edit={edit({ added: 0, removed: 0, hunks: [] })} />);
    expect(screen.getByTestId('file-diff-empty')).toHaveTextContent('No line changes to show');
    expect(screen.queryByTestId('file-diff-counts')).toBeNull();
    expect(screen.queryByTestId('file-diff-copy')).toBeNull();
  });

  it('reads the fence contract, whose hunk fields are snake_case', () => {
    const wire = {
      path: 'notes.txt',
      created: true,
      added: 1,
      removed: 0,
      truncated: false,
      note: '',
      hunks: [
        {
          old_start: 0,
          old_lines: 0,
          new_start: 1,
          new_lines: 1,
          lines: [{ op: 'add' as const, old: null, new: 1, text: '# Notes' }],
        },
      ],
    };
    const bridged = fileDiffFromContract(wire);
    expect(bridged.hunks[0]).toMatchObject({ oldStart: 0, oldLines: 0, newStart: 1, newLines: 1 });
    render(<FileDiff edit={bridged} />);
    expect(screen.getByTestId('file-diff-hunk')).toHaveTextContent('@@ -0,0 +1,1 @@');
    expect(rows()[0]).toHaveTextContent('# Notes');
  });

  it('splits a path where a narrow row gives up', () => {
    expect(splitPath('a/b/c.ts')).toEqual({ dir: 'a/b/', name: 'c.ts' });
    expect(splitPath('c.ts')).toEqual({ dir: '', name: 'c.ts' });
  });

  it('reads the edits a tool_call part carries, in either spelling, and nothing otherwise', () => {
    expect(fileEditsFromPart({ type: 'tool_call', edits: [edit()] })[0].path).toBe(PATH);
    expect(
      fileEditsFromPart({
        edits: [
          {
            path: 'notes.txt',
            created: true,
            added: 1,
            removed: 0,
            hunks: [
              {
                old_start: 0,
                old_lines: 0,
                new_start: 1,
                new_lines: 1,
                lines: [{ op: 'add', old: null, new: 1, text: '# Notes' }],
              },
            ],
          },
        ],
      })[0].hunks[0],
    ).toMatchObject({ oldStart: 0, newStart: 1, newLines: 1 });
    expect(fileEditsFromPart(undefined)).toEqual([]);
    expect(fileEditsFromPart({})).toEqual([]);
    expect(fileEditsFromPart({ edits: 'not json' })).toEqual([]);
    expect(fileEditsFromPart({ edits: [{ hunks: [] }] })).toEqual([]);
  });

  it('turns a parsed native preview into the same shape, counts and all', () => {
    const built = fileEditsFromParsed('src/a.ts', {
      lines: [
        { type: 'hunk', text: '@@ -3,2 +3,3 @@' },
        { type: 'context', text: 'a', oldLine: 3, newLine: 3 },
        { type: 'del', text: 'b', oldLine: 4 },
        { type: 'add', text: 'c', newLine: 4 },
      ],
    });
    expect(built.hunks[0]).toMatchObject({ oldStart: 3, oldLines: 2, newStart: 3, newLines: 3 });
    expect(built.hunks[0].lines).toEqual([
      { op: 'context', old: 3, new: 3, text: 'a' },
      { op: 'del', old: 4, new: null, text: 'b' },
      { op: 'add', old: null, new: 4, text: 'c' },
    ]);
    expect(editCounts(built)).toEqual({ added: 1, removed: 1 });
  });
});
