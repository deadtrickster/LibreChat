/**
 * @jest-environment jsdom
 *
 * What a callee's own tool part adds to the native row: a sentence from the one phrase table — the
 * family's words, present tense while it runs, past once it settled — and its whole-call panel
 * where the host's info body would be. A tool no family covers falls back to `Used <Title>`,
 * where the catalogue title outranks the fence's own words.
 */
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import type { ToolCallChrome } from '../../../react/host';
import { createMessagePartsHost } from '../../../__fixtures__/partsHost';
import { translate } from '../../../__fixtures__/toolCallLocale';
import { MessagePartsHostProvider } from '../../../react/host';
import ToolCall from '../ToolCall';

/* Hoisted with the mock below; the row hands its texts to the progress line. */
function mockProgress(props: Record<string, unknown>): React.ReactElement {
  return <ProgressStub {...(props as Parameters<typeof ProgressStub>[0])} />;
}
jest.mock('../ToolCallInfo', () => ({
  __esModule: true,
  default: () => <div data-testid="host-info" />,
}));
jest.mock('../ProgressText', () => ({
  __esModule: true,
  default: (props: Record<string, unknown>) => mockProgress(props),
}));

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
};

function Host({
  children,
  labelTitles = {},
}: {
  children: React.ReactNode;
  labelTitles?: ToolCallChrome['labelTitles'];
}): React.ReactElement {
  const hostChrome = labelTitles === chrome.labelTitles ? chrome : { ...chrome, labelTitles };
  return (
    <MessagePartsHostProvider
      host={createMessagePartsHost({
        useAutoExpandTools: () => false,
        useToolCallChrome: () => hostChrome,
      })}
    >
      {children}
    </MessagePartsHostProvider>
  );
}

describe('a callee’s own tool part on the native row', () => {
  it('reads as the sentence of what the call did, in the family’s own words', () => {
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
    expect(screen.getByTestId('progress-text')).toHaveTextContent(
      'Ran rm -rf /tmp/cache - removed',
    );
    expect(screen.getByTestId('progress-text')).not.toHaveTextContent('com_ui_tool_name_code');
  });

  it('keeps a blank callee label out of the sentence', () => {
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
    expect(screen.getByTestId('progress-text')).toHaveTextContent('Ran ls - x');
  });

  it('keeps a title from the part’s own rawName when the bridged name says nothing', () => {
    render(
      <Host>
        <ToolCall
          name=""
          rawName="mcp__cad__render_scad"
          args="{}"
          output=""
          initialProgress={1}
          isSubmitting={false}
          runStepStatus="completed"
        />
      </Host>,
    );
    const title = screen.getByTestId('progress-text');
    expect((title.textContent ?? '').replace(/\s+/g, ' ').trim()).not.toBe('');
    expect(title).toHaveTextContent('mcp__cad__render_scad');
  });

  it('names the call before the catalog loads and refines it when the title arrives', () => {
    const row = (labelTitles: ToolCallChrome['labelTitles']) => (
      <Host labelTitles={labelTitles}>
        <ToolCall
          name="render_scad_mcp_cad"
          args='{"name":"cube"}'
          output="rendered"
          initialProgress={1}
          isSubmitting={false}
          runStepStatus="completed"
        />
      </Host>
    );
    const { unmount } = render(row({}));
    expect(screen.getByTestId('progress-text')).toHaveTextContent('Render Scad');
    unmount();

    render(row({ tools: { render_scad_mcp_cad: 'Render CAD model' }, servers: { cad: 'CAD' } }));
    expect(screen.getByTestId('progress-text')).toHaveTextContent('Render CAD model');
  });

  it('lets the catalog’s title for the tool outrank the callee’s own words', () => {
    const row = (labelTitles: ToolCallChrome['labelTitles']) => (
      <Host labelTitles={labelTitles}>
        <ToolCall
          name="render_scad_mcp_cad"
          label="Rendering the cube"
          args='{"name":"cube"}'
          output="rendered"
          initialProgress={1}
          isSubmitting={false}
          runStepStatus="completed"
        />
      </Host>
    );
    const { unmount } = render(row({}));
    expect(screen.getByTestId('progress-text')).toHaveTextContent('Rendering the cube');
    unmount();

    render(row({ tools: { render_scad_mcp_cad: 'Render CAD model' }, servers: { cad: 'CAD' } }));
    expect(screen.getByTestId('progress-text')).toHaveTextContent('Render CAD model');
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
