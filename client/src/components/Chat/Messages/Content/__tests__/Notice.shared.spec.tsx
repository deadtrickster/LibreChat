/**
 * The shared-UI proof at unit level: a letibot reply's failed turn and a remote session's failure
 * notice are drawn by the one notice component. A native failed turn keeps the package error card.
 * The staging spec makes the letibot claim in a browser.
 */
import React from 'react';
import { Notice } from '@librechat/chat/components';
import { render, screen } from '@testing-library/react';
import { noticePayload } from 'librechat-data-provider';
import type { LetibotNotice, TMessage } from 'librechat-data-provider';
import { ErrorMessage, UnfinishedMessage } from '../MessageContent';

/* The error card reads endpoint and startup config; outside a chat both queries stay idle. */
jest.mock('~/data-provider', () => ({
  ...jest.requireActual('~/data-provider'),
  useGetEndpointsQuery: () => ({ data: undefined }),
  useGetStartupConfig: () => ({ data: undefined }),
}));
jest.mock('~/hooks/Agents/useTranscriptAgent', () => ({
  useTranscriptAgentsMap: () => undefined,
}));
jest.mock('@librechat/chat/components', () => ({
  ...jest.requireActual('@librechat/chat/components'),
  /** Where a notice sits in the row is the host's business, not the notice's. */
  Container: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
/** What can be done about the failure is the native host's; none of it is under test here. */
jest.mock('~/components/Messages/Content/Error/recovery', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('~/components/Messages/Content/Error/fallback', () => ({
  __esModule: true,
  default: () => null,
}));

const FAILED = 'The turn failed before any text came back.';

const turnFailedNotice: LetibotNotice = {
  version: 1,
  level: 'error',
  kind: 'turn_failed',
  text: FAILED,
  since_ms: 0,
  model: '',
  follow: null,
};

/** What a notice is to the DOM: its identity, how it is announced, the classes and the slots. */
function signature(root: HTMLElement) {
  return {
    testId: root.getAttribute('data-testid'),
    level: root.dataset.level,
    placement: root.dataset.placement,
    kind: root.dataset.kind,
    role: root.getAttribute('role'),
    live: root.getAttribute('aria-live'),
    classes: Array.from(root.classList).sort(),
    slots: Array.from(root.children).map((child) => child.getAttribute('data-testid')),
  };
}

const LETIBOT_ROW = { messageId: 'm1', endpoint: 'letibot' } as TMessage;
const NATIVE_ROW = { messageId: 'm1', endpoint: 'openAI' } as TMessage;

describe('one notice, two origins', () => {
  it('draws a letibot reply failure and a remote failure notice as the same element', () => {
    const reply = render(<ErrorMessage text={FAILED} message={LETIBOT_ROW} />);
    const fromReply = signature(screen.getByTestId('notice'));
    reply.unmount();

    render(<Notice {...noticePayload(turnFailedNotice)} placement="inline" />);
    const fromFence = signature(screen.getByTestId('notice'));

    /** The skin is identical; only the sentence the writer chose and the body differ. */
    expect(fromFence).toEqual({
      ...fromReply,
      kind: 'turn_failed',
    });
    expect(fromReply.level).toBe('error');
    expect(fromReply.role).toBe('alert');
    expect(fromReply.live).toBe('assertive');
  });

  it('leaves the letibot failure its own classified body under the sentence', () => {
    render(<ErrorMessage text={FAILED} message={LETIBOT_ROW} />);

    /* Unclassified prose reads as a model failure; its raw words are a detail for admins only. */
    const body = screen.getByTestId('notice-body');
    expect(body).toHaveTextContent(/could not answer this time\./);
    expect(body).not.toHaveTextContent(FAILED);
  });

  it('states a letibot reply that stopped short in the same notice', () => {
    render(<UnfinishedMessage message={{ ...LETIBOT_ROW, finish_reason: 'length' }} />);

    const notice = screen.getByTestId('notice');
    expect(notice.dataset.level).toBe('error');
    expect(notice).toHaveTextContent('This response stopped before it finished.');
  });

  it('draws a native failure in the error card at the column width, with the error icon', () => {
    render(<ErrorMessage text={FAILED} message={NATIVE_ROW} />);

    expect(screen.queryByTestId('notice')).not.toBeInTheDocument();
    const alert = screen.getByRole('alert');
    expect(alert).toHaveClass('w-full', 'wrap-anywhere');
    expect(screen.getByTestId('error-icon')).toBeInTheDocument();
    expect(alert).toHaveTextContent(/could not answer this time\./);
    expect(alert).not.toHaveTextContent(FAILED);
  });

  it('has no fork-only notice left: the ids are the shared ones everywhere', () => {
    render(<ErrorMessage text={FAILED} message={LETIBOT_ROW} />);

    expect(document.querySelectorAll('[data-testid^="letibot-notice"]')).toHaveLength(0);
    expect(document.querySelectorAll('[data-testid="notice"]')).toHaveLength(1);
  });
});
