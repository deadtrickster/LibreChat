/**
 * @jest-environment jsdom
 */
import React from 'react';
import { Constants } from 'librechat-data-provider';
import { render, screen } from '@testing-library/react';
import type { ToolCallChrome } from '../../../react/host';
import { createMessagePartsHost } from '../../../__fixtures__/partsHost';
import { translate } from '../../../__fixtures__/toolCallLocale';
import { MessagePartsHostProvider } from '../../../react/host';
import ProgressText from '../ProgressText';
import ToolCall from '../ToolCall';

jest.mock('@librechat/client', () => {
  const actual = jest.requireActual('@librechat/client') as Record<string, unknown>;
  const { translate: localize } = jest.requireActual(
    '../../../__fixtures__/toolCallLocale',
  ) as typeof import('../../../__fixtures__/toolCallLocale');
  return { ...actual, useLocalize: () => localize, useLanguage: () => 'en' };
});

/** The row as the app renders it: the real `ProgressText`, so the assertion is on real visible text. */
const chrome: ToolCallChrome = {
  localize: translate,
  mcpServerNames: ['brave-search'],
  labelTitles: {},
  mcpIconUrl: () => undefined,
  bindMCPOAuth: jest.fn().mockResolvedValue({ success: true }),
  bindActionOAuth: jest.fn().mockResolvedValue({ success: true }),
  openUrl: jest.fn(),
  logError: jest.fn(),
  renderProgress: (props) => <ProgressText {...props} />,
  renderInfo: () => null,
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

/** An MCP web search as the app names it: `<tool>_mcp_<server>`. */
const MCP_BRAVE = `brave_web_search${Constants.mcp_delimiter}brave-search`;

describe('tool row label for a brave web search', () => {
  it('names the MCP call by its friendly label, never by its raw id', () => {
    const { container } = render(
      <Host>
        <ToolCall
          name={MCP_BRAVE}
          args='{"query":"letibot"}'
          output='3 results'
          initialProgress={1}
          isSubmitting={false}
          runStepStatus="completed"
        />
      </Host>,
    );
    const row = container;
    expect(row.textContent).toContain('Web Search');
    expect(row.textContent).not.toContain('brave_web_search');
  });

  it('names the bare letibot tool id by the same label', () => {
    const { container } = render(
      <Host>
        <ToolCall
          name="brave_web_search"
          args='{"query":"letibot"}'
          output='3 results'
          initialProgress={1}
          isSubmitting={false}
          runStepStatus="completed"
        />
      </Host>,
    );
    const row = container;
    expect(row.textContent).toContain('Web Search');
    expect(row.textContent).not.toContain('brave_web_search');
  });
});
