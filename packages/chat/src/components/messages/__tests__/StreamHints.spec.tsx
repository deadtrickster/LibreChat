/**
 * @jest-environment jsdom
 */
import { Provider, createStore } from 'jotai';
import { render, screen, act, fireEvent } from '@testing-library/react';
import { ContentTypes } from 'librechat-data-provider';
import type { TMessage } from 'librechat-data-provider';
import { submissionStartFamily } from '../../../react/generation';
import { createChatContract } from '../../../__fixtures__/chat';
import { ChatContext } from '../../../react/chat/context';
import { initEnglish } from '../../../__fixtures__/i18n';
import StoppedNotice, { isStoppedReply } from '../../parts/StoppedNotice';
import Elapsed, { streamState } from '../Elapsed';
import { streamProgress } from '../ContentRow';
import { hasErrorPart } from '../HoverButtons';

beforeAll(initEnglish);

function advance(ms: number) {
  act(() => {
    jest.advanceTimersByTime(ms);
  });
}

describe('streamState', () => {
  const empty = { hasContent: false, size: 0, busy: false };
  const some = { hasContent: true, size: 40, busy: false };

  it('says nothing for the first seconds of a wait', () => {
    expect(streamState(empty, 2, 2)).toBeUndefined();
  });

  it('says it is waiting after a few seconds, and that the model may be down after long', () => {
    expect(streamState(empty, 6, 6)).toBe('waiting');
    expect(streamState(empty, 50, 50)).toBe('not_started');
  });

  it('marks a reply that stopped growing mid-answer as stalled', () => {
    expect(streamState(some, 200, 10)).toBeUndefined();
    expect(streamState(some, 200, 31)).toBe('stalled');
  });

  it('never calls a running tool call stalled', () => {
    expect(streamState({ ...some, busy: true }, 500, 400)).toBeUndefined();
  });
});

describe('streamProgress', () => {
  it('grows with text and counts a tool call still running as busy', () => {
    const message = {
      messageId: 'a',
      content: [
        { type: ContentTypes.TEXT, text: 'Here is a plan' },
        { type: ContentTypes.TOOL_CALL, tool_call: { name: 'search', args: '{}' } },
      ],
    } as unknown as TMessage;
    const progress = streamProgress(message);
    expect(progress.hasContent).toBe(true);
    expect(progress.busy).toBe(true);
    expect(streamProgress({ messageId: 'b', content: [] } as unknown as TMessage)).toEqual({
      hasContent: false,
      size: 0,
      busy: false,
    });
  });
});

describe('Elapsed hints', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  function renderWith(progress: { hasContent: boolean; size: number; busy: boolean }) {
    const store = createStore();
    store.set(submissionStartFamily(0), Date.now());
    const stopGenerating = jest.fn(() => Promise.resolve());
    const view = render(
      <Provider store={store}>
        <ChatContext.Provider value={createChatContract({ stopGenerating })}>
          <Elapsed index={0} progress={progress} />
        </ChatContext.Provider>
      </Provider>,
    );
    return { view, stopGenerating, store };
  }

  it('waits in words, then offers Stop and another model when nothing comes', () => {
    const { stopGenerating } = renderWith({ hasContent: false, size: 0, busy: false });
    expect(screen.queryByTestId('stream-hint')).toBeNull();

    advance(6_000);
    expect(screen.getByTestId('stream-hint')).toHaveTextContent('Waiting for the model');

    advance(40_000);
    const hint = screen.getByTestId('stream-hint');
    expect(hint).toHaveAttribute('data-state', 'not_started');
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(stopGenerating).toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Pick another model' })).toBeInTheDocument();
  });

  it('marks a stall after the reply stops growing, and clears it when words arrive', () => {
    const progress = { hasContent: true, size: 10, busy: false };
    const { view, store } = renderWith(progress);
    advance(31_000);
    expect(screen.getByTestId('stream-hint')).toHaveAttribute('data-state', 'stalled');

    view.rerender(
      <Provider store={store}>
        <ChatContext.Provider value={createChatContract()}>
          <Elapsed index={0} progress={{ ...progress, size: 20 }} />
        </ChatContext.Provider>
      </Provider>,
    );
    advance(1_000);
    expect(screen.queryByTestId('stream-hint')).toBeNull();
  });
});

describe('StoppedNotice', () => {
  const stopped = {
    messageId: 'r1',
    isCreatedByUser: false,
    finish_reason: 'incomplete',
    content: [{ type: ContentTypes.TEXT, text: 'Here is a plan: pack' }],
  } as unknown as TMessage;

  it('marks a stopped reply once nothing streams into it', () => {
    expect(isStoppedReply(stopped, false)).toBe(true);
    expect(isStoppedReply(stopped, true)).toBe(false);
    expect(isStoppedReply({ ...stopped, finish_reason: 'stop' }, false)).toBe(false);
  });

  it('offers "Try again" on the newest reply of a live chat', () => {
    const onRetry = jest.fn();
    render(
      <ChatContext.Provider value={createChatContract({ latestMessageId: 'r1' })}>
        <StoppedNotice message={stopped} onRetry={onRetry} />
      </ChatContext.Provider>,
    );
    expect(screen.getByTestId('stopped-notice')).toHaveTextContent(
      'You stopped this answer before it finished.',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetry).toHaveBeenCalled();
  });

  it('shows the sentence alone outside a live chat', () => {
    render(<StoppedNotice message={stopped} onRetry={jest.fn()} />);
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });
});

describe('hasErrorPart', () => {
  it('finds the error part an agent turn records its failure as', () => {
    expect(
      hasErrorPart({ content: [{ type: ContentTypes.ERROR, error: 'x' }] } as unknown as TMessage),
    ).toBe(true);
    expect(hasErrorPart({ content: [] } as unknown as TMessage)).toBe(false);
  });
});
