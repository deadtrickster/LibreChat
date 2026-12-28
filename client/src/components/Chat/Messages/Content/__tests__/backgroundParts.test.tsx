import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { ChatContext, MessageContext } from '@librechat/chat/react';
import { ContentTypes } from 'librechat-data-provider';
import type { TMessageContentParts } from 'librechat-data-provider';
import BackgroundGroup from '../BackgroundGroup';
import {
  backgroundItems,
  backgroundPartRuns,
  isNoteLine,
  partBackgroundKind,
  relaysAnnouncement,
} from '../backgroundParts';

const note = (kind: string, text: string, label?: string) =>
  ({
    type: ContentTypes.NOTICE,
    notice: { level: 'info', kind, text, ...(label ? { label } : {}) },
  }) as unknown as TMessageContentParts;

const words = (text: string) => ({ type: ContentTypes.TEXT, text }) as TMessageContentParts;

function drawGroup(parts: TMessageContentParts[], defaultOpen?: boolean) {
  return render(
    <ChatContext.Provider
      value={{ ask: jest.fn(), conversation: { endpoint: 'letibot' } } as never}
    >
      <MessageContext.Provider
        value={{ messageId: 'm-1', conversationId: 'c-1', isExpanded: false } as never}
      >
        <BackgroundGroup items={backgroundItems(parts)} defaultOpen={defaultOpen} />
      </MessageContext.Provider>
    </ChatContext.Provider>,
  );
}

describe('background runs over parts', () => {
  const run = [
    note('daemon', 'The daemon restarted (down 1s). Nothing was running.', 'restart'),
    note('room', 'alex (box1/cc-e90320f4-b550-4aa0) joined', '#host · alex@box1'),
    note('room', 'alex (box1/cc-e90320f4-b550-4aa0) joined', '#host · alex@box1'),
    words('Standing by.'),
    note('monitor', 'beyond the ask: wrote a file'),
    words('Nothing pending.'),
  ];

  test('a run starts folded below loud and open at loud, where every note is drawn', () => {
    const { unmount } = drawGroup(run);
    expect(screen.getByTestId('background-group')).toHaveAttribute('data-open', 'false');
    unmount();
    drawGroup(run, true);
    expect(screen.getByTestId('background-group')).toHaveAttribute('data-open', 'true');
  });

  test('notes fold; the model words between them end the run and stay drawn', () => {
    expect([...backgroundPartRuns(run).entries()]).toEqual([[0, 2]]);
  });

  test('a wake turn folds whole, its replies with its notes', () => {
    expect([...backgroundPartRuns(run, true).entries()]).toEqual([[0, 5]]);
    expect([...backgroundPartRuns([...run, null], true).entries()]).toEqual([[0, 2]]);
  });

  test('model words, a tool group or a prompt end a run', () => {
    expect(partBackgroundKind(words('Nothing pending.'))).toBe('reply');
    expect(partBackgroundKind(words('I merged stack 9 and pushed it to the fork.'))).toBe('reply');
    expect(partBackgroundKind(note('prompt', 'run the gate'))).toBe('other');
    expect(
      partBackgroundKind({
        type: ContentTypes.NOTICE,
        notice: { level: 'warn', kind: 'room', text: 'x' },
      } as unknown as TMessageContentParts),
    ).toBe('other');
    expect(backgroundPartRuns([note('monitor', 'one'), null, note('monitor', 'two')]).size).toBe(0);
  });

  test('the folded run counts its kinds and its replies, and opens to rows', () => {
    drawGroup(run);
    const group = screen.getByTestId('background-group');
    expect(within(group).getByTestId('background-summary')).toHaveTextContent(
      '1 restart · 1 room · 1 monitor · 2 replies',
    );
    expect(screen.queryByText('Standing by.')).toBeNull();
    fireEvent.click(within(group).getByTestId('background-summary'));
    expect(within(group).getAllByTestId('background-note')).toHaveLength(3);
    expect(within(group).getByTestId('note-times')).toHaveTextContent('×2');
    expect(within(group).getAllByTestId('background-reply')).toHaveLength(2);
    expect(group).not.toHaveTextContent('cc-e90320f4');
  });

  test('notes alone say no reply count', () => {
    drawGroup([note('monitor', 'one'), note('room', 'two', '#host')]);
    const summary = screen.getByTestId('background-summary');
    expect(summary).toHaveTextContent('1 monitor · 1 room');
    expect(summary).not.toHaveTextContent('repl');
  });
});

describe('note lines', () => {
  test('an info note of a TUI kind is a line, a prompt too; a warning or a run notice is not', () => {
    expect(isNoteLine(note('room', 'hi'))).toBe(true);
    expect(isNoteLine(note('prompt', 'run the gate'))).toBe(true);
    expect(isNoteLine(words('hi'))).toBe(false);
    expect(
      isNoteLine({
        type: ContentTypes.NOTICE,
        notice: { level: 'warn', kind: 'stall', text: 'x' },
      } as unknown as TMessageContentParts),
    ).toBe(false);
  });
});

describe('a relayed announcement', () => {
  const pin = {
    room: 'host',
    seq: 7,
    author: 'letibot@box1',
    ts: 1,
    text: 'stack 10 deployed fleet-wide.',
    by: 'operator',
    ms: 1,
  };

  test('a room line with the pinned words is the banner again; other notes are not', () => {
    expect(relaysAnnouncement(note('room', '"stack 10 deployed fleet-wide."'), [pin])).toBe(true);
    expect(relaysAnnouncement(note('room', 'stack 10 deployed, then more.'), [pin])).toBe(false);
    expect(relaysAnnouncement(note('monitor', 'stack 10 deployed fleet-wide.'), [pin])).toBe(false);
    expect(relaysAnnouncement(words('stack 10 deployed fleet-wide.'), [pin])).toBe(false);
    expect(relaysAnnouncement(note('room', 'stack 10 deployed fleet-wide.'), [])).toBe(false);
  });
});
