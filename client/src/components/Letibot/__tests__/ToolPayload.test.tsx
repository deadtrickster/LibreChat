import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { request } from 'librechat-data-provider';
import type { LetibotToolContract, LetibotToolPayload } from 'librechat-data-provider';
import ToolPayload, { COLLAPSED_ARG_LINES, argsText } from '~/components/Letibot/ToolPayload';
import { TOOL_OWNER_ONLY_MESSAGE, letibotToolUrl } from '~/data-provider/Letibot/tool';

const mockCopy = jest.fn<boolean, [text: string, options?: { format?: string }]>();
jest.mock(
  'copy-to-clipboard',
  () =>
    (...args: unknown[]) =>
      mockCopy(...(args as Parameters<typeof mockCopy>)),
);

const ENDPOINT = 'letibot';
const MODEL = 'e2e-session@staging';

/** A version 2 tool fence's contract, with the keys the row's panel reads. */
function toolOf(over: Partial<LetibotToolContract> = {}): LetibotToolContract {
  return {
    version: 2,
    id: 'call_read_1',
    name: 'read',
    label: '',
    target: 'notes.txt',
    outcome: 'ok',
    summary: '412 passed',
    output: '     1| 412 passed\n',
    args: { path: 'notes.txt' },
    args_bytes: 18,
    args_truncated: false,
    output_bytes: 11,
    output_truncated: false,
    spill: null,
    edits: [],
    ...over,
  };
}

/** The whole call the route answers once the reader asks for it. */
function wholeOf(over: Partial<LetibotToolPayload> = {}): LetibotToolPayload {
  return {
    version: 1,
    id: 'call_read_1',
    name: 'read',
    target: 'notes.txt',
    outcome: 'ok',
    args: { path: 'notes.txt' },
    args_bytes: 18,
    args_truncated: false,
    output: '412 passed\n',
    output_bytes: 11,
    full: true,
    ...over,
  };
}

function renderPanel(tool: LetibotToolContract, endpoint = ENDPOINT, model = MODEL) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, cacheTime: 0 } },
  });
  return render(
    <QueryClientProvider client={client}>
      <ToolPayload tool={tool} endpoint={endpoint} model={model} />
    </QueryClientProvider>,
  );
}

let get: jest.SpyInstance;

beforeEach(() => {
  get = jest.spyOn(request, 'get');
});

afterEach(() => {
  get.mockRestore();
});

describe('argsText', () => {
  test('an object prints pretty, a cut call prints the raw text it was sent, and nothing prints empty', () => {
    expect(argsText({ path: 'a.txt', lines: 2 })).toBe(
      JSON.stringify({ path: 'a.txt', lines: 2 }, null, 2),
    );
    expect(argsText('{"command":"cargo test')).toBe('{"command":"cargo test');
    expect(argsText({})).toBe('');
    expect(argsText(null)).toBe('');
  });
});

describe('LetibotToolPayload', () => {
  test('a version 2 row shows the arguments pretty and the output with the size the fence reported', () => {
    renderPanel(toolOf({ output_bytes: 10900 }));
    const args = screen.getByTestId('tool-payload-args-text');
    expect(args.textContent).toBe(JSON.stringify({ path: 'notes.txt' }, null, 2));
    expect(screen.getByTestId('tool-payload-output-text')).toHaveTextContent('412 passed');
    expect(screen.getByTestId('tool-payload-output-size')).toHaveTextContent('11 KB');
    // Nothing was cut, so nothing offers to read more.
    expect(screen.queryByTestId('tool-payload-load-full')).toBeNull();
  });

  test('arguments past the fold wait behind a control that names how many lines there are', () => {
    const args = Object.fromEntries(
      Array.from({ length: COLLAPSED_ARG_LINES + 4 }, (_, index) => [
        `key${index}`,
        `value${index}`,
      ]),
    );
    const lines = argsText(args).split('\n').length;
    expect(lines).toBeGreaterThan(COLLAPSED_ARG_LINES);
    renderPanel(toolOf({ args, args_bytes: 300 }));
    const body = screen.getByTestId('tool-payload-args-text');
    expect(body.textContent?.split('\n')).toHaveLength(COLLAPSED_ARG_LINES);
    expect(body.textContent).not.toContain('value11');

    const showAll = screen.getByTestId('tool-payload-args-show-all');
    expect(showAll).toHaveTextContent(`Show all ${lines} lines`);
    fireEvent.click(showAll);
    expect(screen.getByTestId('tool-payload-args-text').textContent?.split('\n')).toHaveLength(
      lines,
    );
    expect(screen.queryByTestId('tool-payload-args-show-all')).toBeNull();
  });

  test('a cut call offers to load the whole one, and the whole answer replaces both halves', async () => {
    const whole = wholeOf({
      args: { path: 'notes.txt', lines: 4000 },
      args_bytes: 2043,
      output: 'every one of the 4000 lines\n',
      output_bytes: 10900,
      full: false,
      spill: '407e653df54b025f',
    });
    get.mockResolvedValue(whole);
    renderPanel(
      toolOf({
        id: 'call_read_spilled',
        args: '{"path":"notes.txt","lines":4',
        args_bytes: 2043,
        args_truncated: true,
        output: '     1| xxxxx\n[... 10464 bytes, 96 lines omitted; ...]\n',
        output_bytes: 10900,
        output_truncated: true,
        spill: '407e653df54b025f',
      }),
    );
    // Both halves were cut: one control reads the whole call, and the panel asks for nothing yet.
    const load = screen.getByTestId('tool-payload-load-full');
    expect(load).toHaveTextContent('Load full (11 KB)');
    expect(get).not.toHaveBeenCalled();

    fireEvent.click(load);
    await waitFor(() => expect(screen.getByTestId('tool-payload-gone')).toBeInTheDocument());
    expect(get).toHaveBeenCalledTimes(1);
    expect(get.mock.calls[0][0]).toBe(letibotToolUrl(ENDPOINT, MODEL, 'call_read_spilled'));
    expect(get.mock.calls[0][0]).toContain(
      'endpoint=letibot&model=e2e-session%40staging&call_id=call_read_spilled',
    );

    const args = screen.getByTestId('tool-payload-args-text');
    expect(args.textContent).toBe(JSON.stringify(whole.args, null, 2));
    expect(screen.getByTestId('tool-payload-output-text')).toHaveTextContent(
      'every one of the 4000 lines',
    );
    expect(screen.getByTestId('tool-payload-output-size')).toHaveTextContent('11 KB');
    expect(screen.queryByTestId('tool-payload-load-full')).toBeNull();
    // The spill's file was gone: the row says so under what it kept.
    expect(screen.getByTestId('tool-payload-gone')).toHaveTextContent(
      'The spilled output is gone; this is what the row kept',
    );
  });

  test('a refusal is one line under the control that asked, and the preview stays', async () => {
    get.mockRejectedValue({ response: { status: 403, data: {} } });
    renderPanel(
      toolOf({
        args: { path: 'notes.txt' },
        output: '     1| xxxxx\n[... cut ...]\n',
        output_bytes: 10900,
        output_truncated: true,
      }),
    );
    fireEvent.click(screen.getByTestId('tool-payload-load-full'));
    const refusal = await screen.findByTestId('tool-payload-refusal');
    expect(refusal).toHaveTextContent(TOOL_OWNER_ONLY_MESSAGE);
    expect(screen.getByTestId('tool-payload-output-text')).toHaveTextContent('xxxxx');
    // The control is still there to try again.
    expect(screen.getByTestId('tool-payload-load-full')).toBeEnabled();
  });

  test("head-api's own sentence is what the refusal shows when it wrote one", async () => {
    get.mockRejectedValue({
      response: {
        status: 404,
        data: {
          error: {
            code: 'no_call',
            message: 'session `e2e-session@staging` holds no tool call `call_read_elses`',
          },
        },
      },
    });
    renderPanel(toolOf({ id: 'call_read_elses', output_truncated: true, output_bytes: 500 }));
    fireEvent.click(screen.getByTestId('tool-payload-load-full'));
    expect(await screen.findByTestId('tool-payload-refusal')).toHaveTextContent(
      'holds no tool call `call_read_elses`',
    );
  });

  test('a row that changed a file keeps its output out of the panel, and its arguments in', () => {
    renderPanel(
      toolOf({
        name: 'edit',
        target: 'src/app.ts',
        args: { path: 'src/app.ts' },
        edits: [
          {
            path: 'src/app.ts',
            created: false,
            added: 1,
            removed: 1,
            truncated: false,
            note: '',
            hunks: [],
          },
        ],
      }),
    );
    expect(screen.getByTestId('tool-payload-args-text')).toBeInTheDocument();
    expect(screen.queryByTestId('tool-payload-output')).toBeNull();
  });

  test('a version 1 row with no arguments shows only its output, and nothing offers what it cannot ask', () => {
    renderPanel(
      toolOf({
        version: 1,
        args: null,
        args_bytes: 0,
        output_bytes: 0,
        output_truncated: false,
      }),
    );
    expect(screen.queryByTestId('tool-payload-args')).toBeNull();
    expect(screen.getByTestId('tool-payload-output-text')).toHaveTextContent('412 passed');
    expect(screen.queryByTestId('tool-payload-load-full')).toBeNull();
  });

  test('a call with no arguments at all has no arguments section', () => {
    renderPanel(toolOf({ args: {}, args_bytes: 0 }));
    expect(screen.queryByTestId('tool-payload-args')).toBeNull();
    expect(screen.getByTestId('tool-payload-output-text')).toBeInTheDocument();
  });

  test('a cut call whose session is unknown reads nothing: there is no route to ask', () => {
    renderPanel(toolOf({ output_truncated: true }), '', '');
    expect(screen.queryByTestId('tool-payload-load-full')).toBeNull();
  });

  test('the output copies as plain text, and the button says it did', () => {
    jest.useFakeTimers();
    mockCopy.mockReset();
    mockCopy.mockReturnValue(true);
    renderPanel(toolOf({ output: '     1| 412 passed\n     2| all green\n' }));
    const button = screen.getByTestId('tool-payload-output-copy');
    expect(button).toHaveAttribute('aria-label', 'Copy output');
    fireEvent.click(button);
    expect(mockCopy).toHaveBeenCalledWith('     1| 412 passed\n     2| all green\n', {
      format: 'text/plain',
    });
    expect(button).toHaveAttribute('aria-label', 'Copied');
    act(() => jest.advanceTimersByTime(2100));
    expect(button).toHaveAttribute('aria-label', 'Copy output');
    jest.useRealTimers();
  });
});
