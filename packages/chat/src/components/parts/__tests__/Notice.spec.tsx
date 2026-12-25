/**
 * @jest-environment jsdom
 */
import { fireEvent, render, screen } from '@testing-library/react';
import type { NoticeLevel } from 'librechat-data-provider';
import { noticeKey, noticeLevel, noticeTitle, sinceLabel } from '../notice';
import { initEnglish } from '../../../__fixtures__/i18n';
import { Notice } from '../Notice';

beforeAll(initEnglish);

const STALL = {
  level: 'warn' as const,
  text: 'The provider has not answered for 90 s.',
  kind: 'stall',
  sinceMs: 1_760_000_000_000,
  model: 'e2e-session@staging',
};

describe('noticeLevel', () => {
  it('keeps the levels a writer named and reads anything else as info', () => {
    expect(noticeLevel('warn')).toBe('warn');
    expect(noticeLevel('error')).toBe('error');
    expect(noticeLevel('critical')).toBe('info');
    expect(noticeLevel(undefined)).toBe('info');
  });
});

describe('sinceLabel', () => {
  it('says how long a notice has stood, in the coarsest unit that still counts', () => {
    expect(sinceLabel(0, 45_000)).toBe('0m');
    expect(sinceLabel(0, 2 * 60_000)).toBe('2m');
    expect(sinceLabel(0, 3 * 60 * 60_000)).toBe('3h');
    expect(sinceLabel(0, 26 * 60 * 60_000)).toBe('1d');
    /** A clock that ran backwards is not a notice standing for negative time. */
    expect(sinceLabel(10_000, 0)).toBe('0m');
  });
});

describe('noticeTitle and noticeKey', () => {
  it('names what the notice is about, how long it has stood and which model it names', () => {
    expect(noticeTitle(STALL, STALL.sinceMs + 5 * 60_000)).toBe(
      'stall · since 5m · e2e-session@staging',
    );
    expect(noticeTitle({ level: 'info', text: 'x' })).toBe('');
  });

  it('keys the same notice across polls, so a dismissed one stays hidden', () => {
    const a = noticeKey(STALL);
    expect(noticeKey({ ...STALL })).toBe(a);
    /* A start counted back from an age moves by a poll's latency: the same notice still. */
    expect(noticeKey({ ...STALL, sinceMs: STALL.sinceMs + 250 })).toBe(a);
    expect(noticeKey({ ...STALL, sinceMs: STALL.sinceMs + 10 * 60_000 })).not.toBe(a);
    expect(noticeKey({ ...STALL, text: 'Something else.' })).not.toBe(a);
  });
});

describe('a start that is no time', () => {
  it('says no since for a zero, an age or a missing start', () => {
    for (const sinceMs of [0, 120_000, undefined]) {
      const { unmount } = render(
        <Notice {...STALL} sinceMs={sinceMs} now={STALL.sinceMs} placement="pinned" />,
      );
      expect(screen.queryByTestId('notice-since')).toBeNull();
      unmount();
    }
    expect(noticeTitle({ ...STALL, sinceMs: 0 })).toBe('stall · e2e-session@staging');
  });
});

describe('Notice, inline', () => {
  it('is one line with the level icon and the sentence, never the payload', () => {
    const { container } = render(
      <Notice {...STALL} now={STALL.sinceMs + 3 * 60_000} placement="inline" />,
    );

    const line = screen.getByTestId('notice');
    expect(line).toHaveAttribute('data-level', 'warn');
    expect(line).toHaveAttribute('data-placement', 'inline');
    expect(line).toHaveAttribute('data-kind', 'stall');
    expect(line).toHaveAttribute('role', 'status');
    expect(screen.getByTestId('notice-icon')).toHaveClass('text-status-warning');
    expect(screen.getByTestId('notice-body')).toHaveTextContent(
      'The provider has not answered for 90 s.',
    );
    expect(line).toHaveAttribute('title', 'stall · since 3m · e2e-session@staging');
    expect(container.textContent).not.toContain('sinceMs');
  });

  it.each([
    ['error', 'text-status-error'],
    ['info', 'text-status-info'],
  ])('a %s notice wears its own icon', (level, ink) => {
    render(
      <Notice
        level={level as NoticeLevel}
        text="Switched to the backup model."
        placement="inline"
      />,
    );

    expect(screen.getByTestId('notice')).toHaveAttribute('data-level', level);
    expect(screen.getByTestId('notice-icon')).toHaveClass(ink);
  });

  /** The darkest level is the transcript's failure box: the same one a native failed turn wears. */
  it('wears the failure box, and says so to a screen reader', () => {
    render(<Notice level="error" text="The turn failed." kind="turn_failed" placement="inline" />);

    const box = screen.getByTestId('notice');
    expect(box).toHaveAttribute('role', 'alert');
    expect(box).toHaveAttribute('aria-live', 'assertive');
    expect(box).toHaveClass(
      'border-status-error-border',
      'bg-status-error-subtle',
      'text-text-secondary',
    );
  });

  it('carries no controls: the turn is history', () => {
    render(<Notice level="error" text="The turn failed." placement="inline" />);

    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });
});

describe('Notice, pinned', () => {
  it('stands above the composer with how long it has stood and a way to put it away', () => {
    const onDismiss = jest.fn();
    render(
      <Notice
        {...STALL}
        now={STALL.sinceMs + 2 * 60_000}
        placement="pinned"
        onDismiss={onDismiss}
      />,
    );

    const banner = screen.getByTestId('notice');
    expect(banner).toHaveAttribute('data-placement', 'pinned');
    expect(banner).toHaveAttribute('role', 'status');
    expect(banner).toHaveAttribute('aria-live', 'polite');
    expect(banner).toHaveClass('border-status-warning-border', 'mb-2');
    expect(screen.getByTestId('notice-since')).toHaveTextContent('since 2m');
    expect(banner).toHaveAttribute('title', 'stall · since 2m · e2e-session@staging');

    fireEvent.click(screen.getByTestId('notice-action-dismiss'));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('closes on Escape while the key is inside it', () => {
    const onDismiss = jest.fn();
    render(<Notice {...STALL} placement="pinned" onDismiss={onDismiss} />);

    const banner = screen.getByTestId('notice');
    fireEvent.keyDown(banner, { key: 'Escape' });
    expect(onDismiss).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(banner, { key: 'Enter' });
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('offers the controls the host names, disabled while a turn runs', () => {
    const onRetry = jest.fn();
    render(
      <Notice
        level="error"
        text="The turn failed."
        kind="turn_failed"
        placement="pinned"
        actions={[{ id: 'retry', label: 'Retry', onClick: onRetry, disabled: true }]}
      />,
    );

    const retry = screen.getByTestId('notice-action-retry');
    expect(retry).toBeDisabled();
    fireEvent.click(retry);
    expect(onRetry).not.toHaveBeenCalled();
  });
});

describe('Notice with a body of its own', () => {
  it('keeps the skin and lets the host say what it knows', () => {
    render(
      <Notice level="error" text="Rate limited" placement="inline">
        <p>Balance is out on the provider.</p>
      </Notice>,
    );

    const box = screen.getByTestId('notice');
    expect(box).toHaveAttribute('role', 'alert');
    expect(screen.getByTestId('notice-icon')).toHaveClass('text-status-error');
    expect(screen.getByTestId('notice-body')).toHaveTextContent('Balance is out on the provider.');
    /** The sentence is the tooltip, not a second line the body already explains. */
    expect(box).toHaveAttribute('title', '');
    expect(screen.getByTestId('notice-body')).not.toHaveTextContent('Rate limited');
  });
});

describe('a note the harness put in the session', () => {
  const MONITOR = '[monitor] beyond the ask: wrote /tmp/x.js outside the worktree';

  it.each([
    ['monitor', 'monitor'],
    ['room', 'room'],
    ['meanwhile', 'meanwhile'],
    ['transcript_note', 'note'],
  ])('%s is a quiet line with its chip, not a status notice', (kind, chip) => {
    render(<Notice level="info" text={MONITOR} kind={kind} placement="inline" />);
    const note = screen.getByTestId('notice');
    expect(note).toHaveAttribute('data-note', 'true');
    expect(note).toHaveAttribute('role', 'note');
    expect(note).toHaveAttribute('data-kind', kind);
    expect(screen.getByTestId('notice-chip')).toHaveTextContent(chip);
    // The chip says the kind, so the line's own `[monitor]` tag is not repeated.
    expect(note).toHaveTextContent(MONITOR.replace('[monitor] ', ''));
    expect(note).not.toHaveTextContent('[monitor]');
    expect(screen.queryByTestId('notice-icon')).toBeNull();
  });

  it('a notice of any other kind, or pinned, stays the notice it was', () => {
    const { unmount } = render(<Notice level="info" text="x" kind="stall" placement="inline" />);
    expect(screen.getByTestId('notice')).not.toHaveAttribute('data-note');
    expect(screen.getByTestId('notice-icon')).toBeInTheDocument();
    unmount();
    render(<Notice level="info" text="x" kind="monitor" placement="pinned" />);
    expect(screen.getByTestId('notice')).not.toHaveAttribute('data-note');
  });
});

it('a delivered message shows its first line and opens to the rest', () => {
  const text = '#7305 [host] from letibot@staging (external) to all, announce\n> the quoted body';
  render(<Notice level="info" text={text} kind="room" placement="inline" />);
  const note = screen.getByTestId('notice');
  expect(note.tagName).toBe('DETAILS');
  expect(note).not.toHaveAttribute('open');
  expect(note.querySelector('summary')).toHaveTextContent('#7305 [host] from letibot@staging');
  expect(screen.getByTestId('notice-body')).toHaveTextContent('> the quoted body');
});

it('a room note names its room and short sender, the kind as a word, no pill, folded to one line', () => {
  render(
    <Notice
      level="info"
      text="stack 10 deployed fleet-wide."
      kind="room"
      label="#host · letibot@staging"
      placement="inline"
    />,
  );
  const note = screen.getByTestId('notice');
  expect(note.tagName).toBe('DETAILS');
  expect(screen.queryByTestId('notice-icon-note')).toBeNull();
  expect(screen.getByTestId('notice-chip')).toHaveTextContent('room');
  expect(screen.getByTestId('notice-chip')).toBeVisible();
  expect(screen.getByTestId('notice-room')).toHaveTextContent('#host');
  expect(screen.getByTestId('notice-from')).toHaveTextContent(/^letibot$/);
  expect(screen.getByTestId('notice-from')).toHaveAttribute('title', 'letibot@staging');
  expect(screen.getByTestId('notice-text')).toHaveTextContent('stack 10 deployed fleet-wide.');
});

it('a long note folds to one shortened line and opens to its text drawn by the host', () => {
  const long = `beyond the ask: wrote /home/alex/.cache/letibot/gc/box1/s-1/tmp/spill/a.js; added a skip to /home/alex/.cache/letibot/gc/box1/s-1/tmp/spill/b.js`;
  render(
    <Notice
      level="info"
      text={long}
      shortText="beyond the ask: wrote …/spill/a.js; added a skip to …/spill/b.js"
      renderText={(t) => <span data-testid="drawn">{t.length}</span>}
      kind="monitor"
      placement="inline"
    />,
  );
  const note = screen.getByTestId('notice');
  expect(note.tagName).toBe('DETAILS');
  expect(screen.getByTestId('notice-text')).toHaveTextContent('…/spill/a.js');
  expect(screen.queryByTestId('notice-tag')).toBeNull();
  fireEvent.click(note.querySelector('summary') as HTMLElement);
  (note as HTMLDetailsElement).open = true;
  fireEvent(note, new Event('toggle'));
  expect(screen.getByTestId('drawn')).toHaveTextContent(String(long.length));
});

it('a daemon line names its tag as the kind word', () => {
  render(
    <Notice
      level="info"
      text="The daemon restarted (down 1s). Nothing was running."
      kind="daemon"
      label="restart"
      placement="inline"
    />,
  );
  const note = screen.getByTestId('notice');
  expect(note).toHaveAttribute('data-tag', 'restart');
  expect(screen.queryByTestId('notice-tag')).toBeNull();
  expect(screen.getByTestId('notice-chip')).toHaveTextContent('restart');
  expect(screen.getByTestId('notice-text')).toHaveTextContent('The daemon restarted');
});

it('a tap reads a pinned notice whole, a second folds it again', () => {
  render(<Notice {...STALL} placement="pinned" />);
  const sentence = screen.getByTitle(STALL.text);
  expect(sentence).toHaveClass('line-clamp-2');
  fireEvent.click(sentence);
  expect(sentence).not.toHaveClass('line-clamp-2');
  expect(sentence).toHaveAttribute('data-open', 'true');
  expect(screen.getByTestId('notice')).toHaveAttribute('data-open', 'true');
  fireEvent.click(sentence);
  expect(sentence).toHaveClass('line-clamp-2');
  expect(screen.getByTestId('notice')).not.toHaveAttribute('data-open');
});
