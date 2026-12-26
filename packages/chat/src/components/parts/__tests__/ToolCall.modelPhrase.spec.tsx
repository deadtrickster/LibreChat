/**
 * @jest-environment jsdom
 *
 * A settled call no phrase template covers asks the host's small model for a sentence, by its
 * shape alone: the tool, its argument keys and its target, never an argument's value. The table's
 * fallback stands until the answer lands, and a call a family covers asks nothing.
 */
import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import type { ToolCallChrome } from '../../../react/host';
import type { ToolPhraseAsk, ToolPhraseLoader } from '../../../react/parts/phrase';
import { createMessagePartsHost } from '../../../__fixtures__/partsHost';
import { translate } from '../../../__fixtures__/toolCallLocale';
import { MessagePartsHostProvider } from '../../../react/host';
import { ToolPhraseLoaderContext } from '../../../react/parts/phrase';
import ToolCall from '../ToolCall';

/* Hoisted with the mock below: the line shows the sentence for the row's phase. */
function mockProgress(props: Record<string, unknown>): React.ReactElement {
  const { finishedText, inProgressText, phase } = props as {
    finishedText?: string;
    inProgressText?: string;
    phase?: string;
  };
  return (
    <div data-testid="progress-text">{phase === 'running' ? inProgressText : finishedText}</div>
  );
}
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

function renderRow(row: React.ReactElement, loader: ToolPhraseLoader | null) {
  return render(
    <MessagePartsHostProvider
      host={createMessagePartsHost({
        useAutoExpandTools: () => false,
        useToolCallChrome: () => chrome,
      })}
    >
      <ToolPhraseLoaderContext.Provider value={loader}>{row}</ToolPhraseLoaderContext.Provider>
    </MessagePartsHostProvider>,
  );
}

describe('a tool row the phrase table does not cover', () => {
  it('takes the small model’s sentence, asked by the call’s shape alone', async () => {
    const asks: ToolPhraseAsk[] = [];
    const loader: ToolPhraseLoader = async (ask) => {
      asks.push(ask);
      return { done: 'Rendered the cube', running: 'Rendering the cube…' };
    };
    renderRow(
      <ToolCall
        name="render_scad_mcp_cad"
        args='{"source":"cube 20 mm","name":"e2e-cube"}'
        target="e2e-cube"
        output="rendered"
        initialProgress={1}
        isSubmitting={false}
        runStepStatus="completed"
      />,
      loader,
    );
    await waitFor(() =>
      expect(screen.getByTestId('progress-text')).toHaveTextContent('Rendered the cube'),
    );
    expect(asks).toEqual([
      { name: 'render_scad_mcp_cad', argKeys: ['name', 'source'], target: 'e2e-cube' },
    ]);
  });

  it('keeps the fallback when the host has no phrase to give', async () => {
    const loader = jest.fn<ReturnType<ToolPhraseLoader>, Parameters<ToolPhraseLoader>>(
      async () => null,
    );
    renderRow(
      <ToolCall
        name="render_scad_mcp_cad"
        args="{}"
        output="rendered"
        initialProgress={1}
        isSubmitting={false}
        runStepStatus="completed"
      />,
      loader,
    );
    await screen.findByTestId('progress-text');
    expect(loader).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('progress-text').textContent).toMatch(/^Used /);
  });

  it('asks nothing for a call a family template covers, or one still running', () => {
    const loader = jest.fn<ReturnType<ToolPhraseLoader>, Parameters<ToolPhraseLoader>>(
      async () => null,
    );
    renderRow(
      <>
        <ToolCall
          name="web_search"
          args='{"query":"letibot"}'
          output="three results"
          initialProgress={1}
          isSubmitting={false}
          runStepStatus="completed"
        />
        <ToolCall name="render_scad_mcp_cad" args="{}" initialProgress={0.1} isSubmitting isLast />
      </>,
      loader,
    );
    expect(loader).not.toHaveBeenCalled();
  });
});
