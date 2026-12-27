import React from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import FileChangesSummary from '../FileChangesSummary';
import FileDiff, { FileDiffRevealProvider, scrollUnderHeader } from '../FileDiff';
import type { FileChangeRow } from '../FileChangesSummary';
import type { FileDiffEdit } from '../FileDiff';

afterEach(cleanup);

const PATH = 'packages/client/src/components/Chat/Messages/Content/Part.tsx';

const line = (op: 'context' | 'add' | 'del', at: number, text: string) => ({
  op,
  old: op === 'add' ? null : at,
  new: op === 'del' ? null : at,
  text,
});

const edit = (over: Partial<FileDiffEdit> = {}): FileDiffEdit => ({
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
        line('add', 11, 'const b = 3;'),
      ],
    },
  ],
  ...over,
});

/** A card of 30 lines, so a jump to it can be told from a fold. */
const longEdit = (): FileDiffEdit => ({
  path: PATH,
  created: false,
  added: 0,
  removed: 0,
  truncated: false,
  hunks: [
    {
      oldStart: 1,
      oldLines: 30,
      newStart: 1,
      newLines: 30,
      lines: Array.from({ length: 30 }, (_, index) =>
        line('context', index + 1, `line ${index + 1}`),
      ),
    },
  ],
});

const rows: FileChangeRow[] = [
  { path: PATH, added: 2, removed: 1, created: false },
  { path: 'notes.md', added: 3, removed: 0, created: true },
];

describe('FileChangesSummary', () => {
  it('lists each file once with its counts and the new-file mark', () => {
    render(<FileChangesSummary rows={rows} />);
    expect(screen.getByTestId('file-changes')).toHaveTextContent('Files changed this turn');
    const listed = screen.getAllByTestId('file-change-row');
    expect(listed.map((row) => row.getAttribute('data-file-path'))).toEqual([PATH, 'notes.md']);
    expect(listed[0]).toHaveTextContent('+2');
    expect(listed[0]).toHaveTextContent('-1');
    expect(within(listed[0]).queryByText('new file')).toBeNull();
    expect(within(listed[1]).getByText('new file')).toBeInTheDocument();
    expect(within(listed[1]).getByTestId('file-change-counts-added')).toHaveTextContent('+3');
    expect(within(listed[1]).getByTestId('file-change-counts-removed')).toHaveTextContent('-0');
    expect(listed[0]).toHaveAttribute('title', PATH);
    expect(within(listed[0]).getByTestId('file-change-dir')).toHaveTextContent(
      'packages/client/src/components/Chat/Messages/Content/',
    );
    expect(within(listed[0]).getByTestId('file-change-name')).toHaveTextContent('Part.tsx');
  });

  it('draws nothing for a turn that changed no files', () => {
    render(<FileChangesSummary rows={[]} />);
    expect(screen.queryByTestId('file-changes')).toBeNull();
  });

  it('takes the heading its host uses', () => {
    render(<FileChangesSummary rows={rows} title="Workspace changes" />);
    expect(screen.getByTestId('file-changes')).toHaveTextContent('Workspace changes');
  });

  it('keeps whatever the host puts on the row, download included', () => {
    render(
      <FileChangesSummary
        rows={[{ path: 'out/report.pdf', trailing: <a href="/f">{'Download'}</a> }]}
      />,
    );
    expect(screen.getByTestId('file-change-row')).toHaveTextContent('Download');
    // A row with no counts says none, rather than "+0 -0".
    expect(
      within(screen.getByTestId('file-change-row')).queryByTestId('file-change-counts'),
    ).toBeNull();
  });
});

describe('a summary row jumping to its diff', () => {
  it('opens the last card of its file, all of it, and moves focus to its header', () => {
    render(
      <FileDiffRevealProvider>
        <FileDiff edit={edit()} />
        <FileDiff edit={edit({ path: 'notes.md', created: true, hunks: [] })} />
        <FileDiff edit={longEdit()} />
        <FileChangesSummary rows={rows} />
      </FileDiffRevealProvider>,
    );
    const cards = screen.getAllByTestId('file-diff');
    // The first and last cards share a path. The reader closes them; the jump must reopen the LAST one.
    fireEvent.click(within(cards[0]).getByTestId('file-diff-header'));
    fireEvent.click(within(cards[2]).getByTestId('file-diff-header'));
    expect(cards[2]).toHaveAttribute('data-open', 'false');
    fireEvent.click(screen.getAllByTestId('file-change-row')[0]);
    expect(cards[2]).toHaveAttribute('data-open', 'true');
    expect(within(cards[2]).getAllByTestId('file-diff-line')).toHaveLength(30);
    expect(within(cards[2]).getByTestId('file-diff-header')).toHaveFocus();
    expect(within(cards[1]).getByTestId('file-diff-header')).not.toHaveFocus();
  });

  it("brings the card's own top under the chat header, not to the middle", () => {
    jest.useFakeTimers();
    const scrolled: ScrollIntoViewOptions[] = [];
    const original = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = function (
      this: HTMLElement,
      options?: boolean | ScrollIntoViewOptions,
    ) {
      if (this.dataset.testid === 'file-diff') {
        scrolled.push(options as ScrollIntoViewOptions);
      }
    };
    try {
      render(
        <FileDiffRevealProvider>
          <FileDiff edit={edit()} />
          <FileChangesSummary rows={rows} />
        </FileDiffRevealProvider>,
      );
      fireEvent.click(screen.getAllByTestId('file-change-row')[0]);
      jest.runAllTimers();
      expect(scrolled).toEqual([{ block: 'start', behavior: 'smooth' }]);
    } finally {
      HTMLElement.prototype.scrollIntoView = original;
      jest.useRealTimers();
    }
  });

  it('leaves room for the header that floats over the scroll area', () => {
    const header = document.createElement('div');
    header.dataset.testid = 'chat-header';
    header.getBoundingClientRect = () => ({ bottom: 52 }) as DOMRect;
    document.body.appendChild(header);
    const card = document.createElement('div');
    card.scrollIntoView = jest.fn();
    document.body.appendChild(card);
    scrollUnderHeader(card);
    expect(card.style.scrollMarginTop).toBe('60px');
    expect(card.scrollIntoView).toHaveBeenCalledWith({ block: 'start', behavior: 'smooth' });
    header.remove();
    card.remove();
  });

  it('leaves a file with no diff card in the message a plain row, not a button that does nothing', () => {
    render(
      <FileDiffRevealProvider>
        <FileDiff edit={edit({ path: 'notes.md', created: true })} />
        <FileChangesSummary rows={rows} />
      </FileDiffRevealProvider>,
    );
    const [listed, drawn] = screen.getAllByTestId('file-change-row');
    expect(listed.tagName).toBe('DIV');
    expect(within(listed).queryByRole('button')).toBeNull();
    expect(drawn.tagName).toBe('BUTTON');
  });
});
