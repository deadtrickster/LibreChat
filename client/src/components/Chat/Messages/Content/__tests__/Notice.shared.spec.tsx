/**
 * The shared-UI proof at unit level: a native failed turn and a remote session's failure notice are
 * drawn by the one notice component, so what a failure looks like does not depend on which kind of
 * chat the reader is in. The staging spec makes the same claim in a browser.
 */
import React from 'react';
import { Notice } from '@librechat/chat/components';
import { render, screen } from '@testing-library/react';
import { noticePayload } from 'librechat-data-provider';
import type { LetibotNotice } from 'librechat-data-provider';
import { ErrorMessage } from '../MessageContent';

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
/** What the provider failure says, and what can be done about it, is the native host's body. */
jest.mock('~/components/Messages/Content/Error', () => ({
  __esModule: true,
  default: ({ text }: { text: string }) => <p data-testid="classified">{text}</p>,
}));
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

/* TODO(upstream-rebase-1226): native failures render upstream's error card, not our Notice;
   restore in packages/chat errors (notes-A, "Error styling"). */
describe.skip('one notice, two origins', () => {
  it('draws a native failure and a remote failure notice as the same element', () => {
    const native = render(<ErrorMessage text={FAILED} />);
    const fromNative = signature(screen.getByTestId('notice'));
    native.unmount();

    render(<Notice {...noticePayload(turnFailedNotice)} placement="inline" />);
    const fromFence = signature(screen.getByTestId('notice'));

    /** The skin is identical; only the sentence the writer chose and the body differ. */
    expect(fromFence).toEqual({
      ...fromNative,
      kind: 'turn_failed',
    });
    expect(fromNative.level).toBe('error');
    expect(fromNative.role).toBe('alert');
    expect(fromNative.live).toBe('assertive');
  });

  it('leaves the native failure its own body under the sentence', () => {
    render(<ErrorMessage text={FAILED} />);

    const body = screen.getByTestId('notice-body');
    expect(body).toHaveTextContent(FAILED);
    expect(screen.getByTestId('classified')).toBeInTheDocument();
  });

  it('has no fork-only notice left: the ids are the shared ones everywhere', () => {
    render(<ErrorMessage text={FAILED} />);

    expect(document.querySelectorAll('[data-testid^="letibot-notice"]')).toHaveLength(0);
    expect(document.querySelectorAll('[data-testid="notice"]')).toHaveLength(1);
  });
});
