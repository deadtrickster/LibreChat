/**
 * @jest-environment jsdom
 */
import React from 'react';
import { render, screen } from '@testing-library/react';
import type { ToolCallChrome } from '../../../react/host';
import { createMessagePartsHost } from '../../../__fixtures__/partsHost';
import { translate } from '../../../__fixtures__/toolCallLocale';
import { MessagePartsHostProvider } from '../../../react/host';
import ToolCall from '../ToolCall';
import type { ToolCallProps } from '../ToolCall';

jest.mock('@librechat/client', () => {
  const { translate: localize } = jest.requireActual(
    '../../../__fixtures__/toolCallLocale',
  ) as typeof import('../../../__fixtures__/toolCallLocale');
  return {
    ...jest.requireActual('@librechat/client'),
    useLocalize: () => localize,
  };
});

/** The row's own words for a call are the collapsed header's text. A host that read them from a
 *  contract must not lose them to the shape of an argument string it does not author. */
type ProgressStubProps = {
  finishedText?: string;
  inProgressText?: string;
};

function ProgressStub({ finishedText, inProgressText }: ProgressStubProps) {
  return <div data-testid="progress-text">{finishedText || inProgressText}</div>;
}

const chrome = {
  localize: translate,
  mcpServerNames: [],
  labelTitles: {},
  mcpIconUrl: () => undefined,
  bindMCPOAuth: jest.fn(),
  bindActionOAuth: jest.fn(),
  openUrl: jest.fn(),
  logError: jest.fn(),
  renderProgress: (props: ProgressStubProps) => <ProgressStub {...props} />,
  renderInfo: () => <div data-testid="tool-call-info" />,
  renderIcon: () => null,
  renderAttachments: () => null,
} as unknown as ToolCallChrome;

/** Every case names the arguments it reads; the rest of the row's required props are the defaults. */
function renderRow(props: Pick<ToolCallProps, 'args'> & Partial<ToolCallProps>) {
  return render(
    <MessagePartsHostProvider
      host={createMessagePartsHost({
        useAutoExpandTools: () => false,
        useToolCallChrome: () => chrome,
      })}
    >
      <ToolCall
        initialProgress={1}
        isSubmitting={false}
        name="notes"
        runStepStatus="completed"
        {...props}
      />
    </MessagePartsHostProvider>,
  );
}

describe('the tool row header label', () => {
  it('shows the header label the host set when the arguments carry no intent', () => {
    renderRow({
      args: '{"path":"shared-model-viewer-package"}',
      headerLabel: 'Notes: read x · ok',
    });
    expect(screen.getByTestId('progress-text')).toHaveTextContent('Notes: read x · ok');
  });

  it('shows it for an argument string whose intent is not the first key', () => {
    renderRow({
      args: '{"path":"notes.txt","intent":"read the note"}',
      headerLabel: 'Notes: read the note · ok',
    });
    expect(screen.getByTestId('progress-text')).toHaveTextContent('Notes: read the note · ok');
  });

  it('falls back to the arguments and then the tool name with no header label', () => {
    renderRow({ args: '{"intent":"read the note","path":"notes.txt"}' });
    expect(screen.getByTestId('progress-text')).toHaveTextContent('read the note');
  });

  it('keeps the generic label when neither names the call', () => {
    renderRow({ args: '{"path":"notes.txt"}' });
    expect(screen.getByTestId('progress-text').textContent).not.toBe('');
  });
});
