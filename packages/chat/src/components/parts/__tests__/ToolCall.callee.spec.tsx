/**
 * @jest-environment jsdom
 *
 * What a callee's own tool part adds to the native row: its wording wins over the name-derived
 * label, and its whole-call panel stands where the host's info body would.
 */
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import type { ToolCallChrome } from '../../../react/host';
import { createMessagePartsHost } from '../../../__fixtures__/partsHost';
import { translate } from '../../../__fixtures__/toolCallLocale';
import { MessagePartsHostProvider } from '../../../react/host';
import ToolCall from '../ToolCall';

jest.mock('@librechat/client', () => {
  const actual = jest.requireActual('@librechat/client') as Record<string, unknown>;
  const { translate: localize } = jest.requireActual(
    '../../../__fixtures__/toolCallLocale',
  ) as typeof import('../../../__fixtures__/toolCallLocale');
  return { ...actual, useLocalize: () => localize, useLanguage: () => 'en' };
});

function ProgressStub({ onClick, finishedText }: { onClick?: () => void; finishedText?: string }) {
  return (
    <div data-testid="progress-text" onClick={onClick}>
      {finishedText}
    </div>
  );
}

const chrome: ToolCallChrome = {
  localize: translate,
  mcpServerNames: [],
  labelTitles: {},
  mcpIconUrl: () => undefined,
  bindMCPOAuth: jest.fn().mockResolvedValue({ success: true }),
  bindActionOAuth: jest.fn().mockResolvedValue({ success: true }),
  openUrl: jest.fn(),
  logError: jest.fn(),
  renderProgress: (props) => <ProgressStub {...props} />,
  renderInfo: () => <div data-testid="host-info" />,
  renderIcon: () => null,
  renderAttachments: () => null,
};

function Host({ children }: { children: React.ReactNode }): React.ReactElement {
  return (
    <MessagePartsHostProvider
      host={createMessagePartsHost({
        useAutoExpandTools: () => false,
        useToolCallChrome: () => chrome,
      })}
    >
      {children}
    </MessagePartsHostProvider>
  );
}

describe('a callee’s own tool part on the native row', () => {
  it('says the callee’s label where the name alone says the tool', () => {
    render(
      <Host>
        <ToolCall
          name="bash_tool"
          label="Delete the cache"
          args='{"command":"rm -rf /tmp/cache"}'
          output="removed"
          initialProgress={1}
          isSubmitting={false}
          runStepStatus="completed"
        />
      </Host>,
    );
    expect(screen.getByTestId('progress-text')).toHaveTextContent('Delete the cache');
    expect(screen.getByTestId('progress-text')).not.toHaveTextContent('com_ui_tool_name_code');
  });

  it('falls back to the name-derived label when the callee’s label is blank', () => {
    render(
      <Host>
        <ToolCall
          name="bash_tool"
          label="   "
          args='{"command":"ls"}'
          output="x"
          initialProgress={1}
          isSubmitting={false}
          runStepStatus="completed"
        />
      </Host>,
    );
    expect(screen.getByTestId('progress-text')).toHaveTextContent('com_ui_tool_name_code');
  });

  it('draws the caller’s panel body in place of the host’s, when the call has no own output', () => {
    const { rerender } = render(
      <Host>
        <ToolCall
          name="read_file"
          args=""
          output=""
          infoBody={<div data-testid="callee-panel" />}
          initialProgress={1}
          isSubmitting={false}
          runStepStatus="completed"
        />
      </Host>,
    );
    expect(screen.getByTestId('tool-call')).toBeInTheDocument();
    expect(screen.queryByTestId('host-info')).toBeNull();
    fireEvent.click(screen.getByTestId('progress-text'));
    expect(screen.getByTestId('callee-panel')).toBeInTheDocument();
    expect(screen.queryByTestId('host-info')).toBeNull();

    rerender(
      <Host>
        <ToolCall
          name="read_file"
          args='{"path":"notes.txt"}'
          output="the notes"
          initialProgress={1}
          isSubmitting={false}
          runStepStatus="completed"
        />
      </Host>,
    );
    expect(screen.getByTestId('host-info')).toBeInTheDocument();
    expect(screen.queryByTestId('callee-panel')).toBeNull();
  });
});
