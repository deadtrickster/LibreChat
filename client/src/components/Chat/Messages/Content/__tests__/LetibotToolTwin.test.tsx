/**
 * The jsdom twin of the shared row: a tool call the server mapped out of a remote session's fence
 * and a native agent chat's own call render the same row element, by the same renderers. The
 * negative side: a mapped part draws no row of its own, copies no fence, and synthesizes no
 * `intent` argument.
 */
import React from 'react';
import { RecoilRoot } from 'recoil';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ContentTypes, ToolCallTypes } from 'librechat-data-provider';
import type { TMessageContentParts } from 'librechat-data-provider';
import { render, screen } from '@testing-library/react';
import '~/Providers/MessagePartsHostContext';
import '../toolCallSlots';
import Part from '../Part';

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string, values?: Record<string, string | number>) => {
    const english = jest.requireActual('~/locales/en/translation.json') as Record<string, string>;
    const template = english[key] ?? key;
    return template.replace(/\{\{(\w+)\}\}/g, (_all, name: string) => String(values?.[name] ?? ''));
  },
}));

jest.mock('~/hooks/MCP', () => ({
  useMCPIconMap: () => new Map(),
  useMCPAppFrame: jest.requireActual('~/hooks/MCP/useMCPAppFrame').useMCPAppFrame,
  useMCPServerNames: () => [],
}));

jest.mock('~/hooks/MCP/useAppBridge', () => ({ useAppBridge: jest.fn() }));

jest.mock('~/components/Chat/Messages/Content/Markdown', () => ({
  __esModule: true,
  default: ({ content }: { content: string }) => <div data-testid="markdown">{content}</div>,
}));

/** A native agent chat's own call: args and output as the stream sent them. */
const nativeCall = (
  name: string,
  args: string,
  output: string,
  over: Record<string, unknown> = {},
): TMessageContentParts =>
  ({
    type: ContentTypes.TOOL_CALL,
    tool_call: {
      type: ToolCallTypes.TOOL_CALL,
      id: 'call_1',
      name,
      args,
      output,
      progress: 1,
      runStepStatus: 'completed',
      ...over,
    },
  }) as unknown as TMessageContentParts;

/** The same call as the letibot mapper writes it: the fence's metadata beside the native fields. */
const mappedCall = (
  name: string,
  args: Record<string, unknown>,
  output: string,
  label: string,
  rawName: string,
  over: Record<string, unknown> = {},
): TMessageContentParts =>
  ({
    type: ContentTypes.TOOL_CALL,
    tool_call: {
      type: ToolCallTypes.TOOL_CALL,
      id: 'call_1',
      name,
      args,
      output,
      progress: 1,
      runStepStatus: 'completed',
      rawName,
      outcome: 'ok',
      label,
      summary: 'the summary',
      target: '',
      bytes: output.length,
      ...over,
    },
  }) as unknown as TMessageContentParts;

function renderPart(part: TMessageContentParts) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <RecoilRoot>
        <Part part={part} isSubmitting={false} showCursor={false} isCreatedByUser={false} />
      </RecoilRoot>
    </QueryClientProvider>,
  );
}

/** The row a person sees, with the fence's wording supplied on both sides so they can be compared. */
const rowOf = (part: TMessageContentParts): string => {
  const view = renderPart(part);
  const row = view.container.querySelector('[data-testid="tool-call"]');
  const html = row?.outerHTML ?? '';
  view.unmount();
  return html;
};

describe('a mapped letibot tool part and a native tool call draw the same row', () => {
  it('read_file: one shared row element, byte for byte', () => {
    const read = '     1| one\n     2| two\n';
    const label = 'Read file';
    const native = rowOf(nativeCall('read_file', '{"path":"notes.txt"}', read, { label }));
    const mapped = rowOf(mappedCall('read_file', { path: 'notes.txt' }, read, label, 'read'));
    expect(mapped).not.toBe('');
    expect(mapped).toBe(native);
  });

  it('bash_tool: one shared row element, byte for byte', () => {
    const output = 'total 0\n-rw-r--r-- notes.txt\n';
    const label = 'Run command';
    const native = rowOf(nativeCall('bash_tool', '{"command":"ls -la"}', output, { label }));
    const mapped = rowOf(mappedCall('bash_tool', { command: 'ls -la' }, output, label, 'bash'));
    expect(mapped).not.toBe('');
    expect(mapped).toBe(native);
  });

  it('draws no letibot row of its own, copies no fence, and keeps its own arguments', () => {
    const part = mappedCall('read_file', { path: 'notes.txt' }, '     1| one\n', 'Read', 'read');
    const view = renderPart(part);
    expect(screen.getAllByTestId('tool-call')).toHaveLength(1);
    expect(view.container.querySelectorAll('[data-testid="letibot-tool"]')).toHaveLength(0);
    const row = screen.getByTestId('tool-call');
    expect(row.outerHTML).not.toContain('```');
    expect(row.outerHTML).not.toContain('letibot-');
    expect(view.container.innerHTML).not.toContain('```letibot-');
    // Nothing was synthesized into the arguments: no `intent`, no target/outcome echo.
    const toolCall = (part as unknown as { tool_call: Record<string, unknown> }).tool_call;
    expect(toolCall.args).toEqual({ path: 'notes.txt' });
    expect(JSON.stringify(toolCall.args)).not.toContain('intent');
    expect(row.outerHTML).not.toContain('· ok');
  });
});
