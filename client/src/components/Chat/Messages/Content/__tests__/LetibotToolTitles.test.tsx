/**
 * A list of collapsed mapped tool rows: every row names its call from the part alone, with the
 * MCP catalogs empty, nothing expanded and no request made. The catalogs only refine a title the
 * part already carries; a row never waits on a query to have one.
 */
import React from 'react';
import { RecoilRoot } from 'recoil';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ContentTypes, ToolCallTypes } from 'librechat-data-provider';
import type { TMessageContentParts } from 'librechat-data-provider';
import { render } from '@testing-library/react';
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

/** The catalog is empty here: no servers, no advertised titles. */
jest.mock('~/hooks/MCP', () => ({
  useMCPIconMap: () => new Map(),
  useMCPTitleMap: () => new Map(),
  useMCPAppFrame: jest.requireActual('~/hooks/MCP/useMCPAppFrame').useMCPAppFrame,
  useMCPServerNames: () => [],
}));

jest.mock('~/hooks/MCP/useAppBridge', () => ({ useAppBridge: jest.fn() }));
jest.mock('~/components/Chat/Messages/Content/Markdown', () => ({
  __esModule: true,
  default: ({ content }: { content: string }) => <div data-testid="markdown">{content}</div>,
}));

/** One tool part as the letibot mapper writes it: fence words beside the native fields. */
const mapped = (
  name: string,
  rawName: string,
  args: Record<string, unknown>,
  output: string,
  label?: string,
  target?: string,
): TMessageContentParts =>
  ({
    type: ContentTypes.TOOL_CALL,
    tool_call: {
      type: ToolCallTypes.TOOL_CALL,
      id: `call_${rawName}`,
      name,
      args,
      output,
      progress: 1,
      runStepStatus: 'completed',
      rawName,
      outcome: 'ok',
      ...(label ? { label } : {}),
      target: target ?? '',
      bytes: output.length,
    },
  }) as unknown as TMessageContentParts;

/** Fence → the part the mapper makes of it, with the bridged name it carries. */
const ROWS: Array<{ id: string; part: TMessageContentParts; title: string }> = [
  {
    id: 'mcp',
    part: mapped('render_scad_mcp_cad', 'mcp__cad__render_scad', { source: 'cube' }, 'rendered'),
    title: 'Used Render Scad',
  },
  {
    id: 'read',
    part: mapped('read_file', 'read', { path: 'notes.txt' }, '     1| one\n'),
    title: 'Read notes.txt',
  },
  {
    id: 'bash',
    part: mapped('bash_tool', 'bash', { command: 'ls -la' }, 'notes.txt\n'),
    title: 'Ran ls -la - notes.txt',
  },
  {
    id: 'edit',
    part: mapped('edit_file', 'edit', { path: 'notes.txt' }, 'edited'),
    title: 'Edited notes.txt',
  },
  {
    id: 'create',
    part: mapped('create_file', 'write', { path: 'new.txt' }, 'created'),
    title: 'Wrote new.txt',
  },
  {
    id: 'search',
    part: mapped('brave_web_search', 'brave_web_search', {}, 'three results\n'),
    title: 'Searched the web',
  },
  {
    id: 'labelled',
    part: mapped(
      'brave_web_search',
      'brave_web_search',
      {},
      'three results\n',
      'Searching the web for letibot',
    ),
    title: 'Searched the web',
  },
  {
    id: 'own-words',
    part: mapped('', 'mcp__cad__render_scad', {}, 'rendered'),
    title: 'Used mcp__cad__render_scad',
  },
  {
    id: 'read-v1',
    part: mapped('read_file', 'read', {}, '', undefined, 'notes.txt'),
    title: 'Read notes.txt',
  },
  {
    id: 'edit-v1',
    part: mapped('edit_file', 'edit', {}, '', undefined, 'notes.txt'),
    title: 'Edited notes.txt',
  },
  {
    id: 'bash-label',
    part: mapped('bash_tool', 'bash', {}, 'removed', 'Delete the cache', 'rm -rf /tmp/cache'),
    title: 'Ran rm -rf /tmp/cache - removed',
  },
];

function renderRows() {
  const client = new QueryClient();
  return render(
    <QueryClientProvider client={client}>
      <RecoilRoot>
        {ROWS.map(({ id, part }) => (
          <div key={id} data-row={id}>
            <Part part={part} isSubmitting={false} showCursor={false} isCreatedByUser={false} />
          </div>
        ))}
      </RecoilRoot>
    </QueryClientProvider>,
  );
}

describe('a list of collapsed mapped tool rows', () => {
  const fetchSpy = jest.fn(() => Promise.reject(new Error('no network in this test')));
  const xhrOpen = jest.fn();
  const xhrSend = jest.fn();
  const originalFetch = global.fetch;
  const originalOpen = XMLHttpRequest.prototype.open;
  const originalSend = XMLHttpRequest.prototype.send;

  beforeAll(() => {
    global.fetch = fetchSpy as unknown as typeof fetch;
    XMLHttpRequest.prototype.open = xhrOpen as unknown as typeof originalOpen;
    XMLHttpRequest.prototype.send = xhrSend as unknown as typeof originalSend;
  });

  afterAll(() => {
    global.fetch = originalFetch;
    XMLHttpRequest.prototype.open = originalOpen;
    XMLHttpRequest.prototype.send = originalSend;
  });

  it('shows every title with no expand and no network', () => {
    const { container } = renderRows();

    for (const { id, title } of ROWS) {
      const wrap = container.querySelector(`[data-row="${id}"]`) as HTMLElement;
      const row = wrap.querySelector('[data-testid="tool-call"]');
      expect(row).not.toBeNull();
      const words = (row?.textContent ?? '').replace(/\s+/g, ' ').trim();
      expect(words).not.toBe('');
      expect(words).toContain(title);
    }

    expect(container.querySelectorAll('[aria-expanded="true"]')).toHaveLength(0);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(xhrOpen).not.toHaveBeenCalled();
    expect(xhrSend).not.toHaveBeenCalled();
  });
});
