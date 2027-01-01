/**
 * @jest-environment jsdom
 */
import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import type { ReactElement } from 'react';
import {
  ToolContentPendingContext,
  ToolContentRequestContext,
} from '../../../react/parts/disclosure';
import { ToolPayloadLoaderContext } from '../../../react/parts/payload';
import ToolPayload, { COLLAPSED_ARG_LINES, argsText, formatPayloadBytes } from '../ToolPayload';
import type { ToolPayloadFull, ToolPayloadLoader } from '../../../react/parts/payload';
import type { ToolPayloadProps } from '../ToolPayload';

const mockCopy = jest.fn<boolean, [text: string, options?: { format?: string }]>();
jest.mock(
  'copy-to-clipboard',
  () =>
    (...args: [text: string, options?: { format?: string }]) =>
      mockCopy(...args),
);

jest.mock('@librechat/client', () => ({
  ...jest.requireActual('@librechat/client'),
  useLocalize: () => (key: string, values?: Record<string, unknown>) => {
    const translations: Record<string, string> = {
      com_ui_tool_arguments: 'Arguments',
      com_ui_tool_copy_output: 'Copy output',
      com_ui_tool_load_full: 'Load full',
      com_ui_tool_load_full_size: `Load full (${values?.[0] ?? ''})`,
      com_ui_tool_output_gone: 'The spilled output is gone; this is what the row kept',
      com_ui_tool_output: 'Output',
      com_ui_tool_show_all_lines: `Show all ${values?.[0] ?? ''} lines`,
      com_ui_tool_content_error: "Couldn't load the full tool call.",
      com_ui_copied: 'Copied',
      com_ui_loading: 'Loading...',
    };
    return translations[key] ?? key;
  },
}));

const PREVIEW_OUTPUT = '     1| xxxxx\n[... 10464 bytes, 96 lines omitted; ...]\n';
const WHOLE_OUTPUT = 'every one of the lines\n';

function preview(over: Partial<ToolPayloadProps> = {}): ToolPayloadProps {
  return {
    args: { path: 'notes.txt' },
    output: PREVIEW_OUTPUT,
    truncated: true,
    bytes: 10_900,
    payloadRef: 'call_read_1',
    ...over,
  };
}

function renderPanel(node: ReactElement, loader?: ToolPayloadLoader | null) {
  return render(
    <ToolPayloadLoaderContext.Provider value={loader ?? null}>
      {node}
    </ToolPayloadLoaderContext.Provider>,
  );
}

beforeEach(() => {
  mockCopy.mockReset();
  mockCopy.mockReturnValue(true);
});

describe('argsText', () => {
  it('prints an object pretty, a cut call as the raw text it was sent, and nothing as empty', () => {
    expect(argsText({ path: 'a.txt', lines: 2 })).toBe(
      JSON.stringify({ path: 'a.txt', lines: 2 }, null, 2),
    );
    expect(argsText('{"command":"cargo test')).toBe('{"command":"cargo test');
    expect(argsText({})).toBe('');
    expect(argsText(null)).toBe('');
    expect(argsText(undefined)).toBe('');
  });
});

describe('formatPayloadBytes', () => {
  it('labels a size the way the row does, and says nothing when there is none to show', () => {
    expect(formatPayloadBytes(18)).toBe('18 B');
    expect(formatPayloadBytes(999)).toBe('999 B');
    expect(formatPayloadBytes(1000)).toBe('1 KB');
    expect(formatPayloadBytes(10_900)).toBe('11 KB');
    expect(formatPayloadBytes(1_250_000)).toBe('1.3 MB');
    expect(formatPayloadBytes(null)).toBe('');
    expect(formatPayloadBytes(undefined)).toBe('');
    expect(formatPayloadBytes(-1)).toBe('');
    expect(formatPayloadBytes(Number.NaN)).toBe('');
  });
});

describe('ToolPayload', () => {
  it('shows the call’s arguments pretty and its output with the size the part reports', () => {
    renderPanel(<ToolPayload {...preview({ truncated: false, payloadRef: undefined })} />);
    expect(screen.getByTestId('tool-payload-args-text').textContent).toBe(
      JSON.stringify({ path: 'notes.txt' }, null, 2),
    );
    expect(screen.getByTestId('tool-payload-output-text')).toHaveTextContent('xxxxx');
    expect(screen.getByTestId('tool-payload-output-size')).toHaveTextContent('11 KB');
    // Nothing was cut, so nothing offers to read more.
    expect(screen.queryByTestId('tool-payload-load-full')).toBeNull();
  });

  it('folds arguments past the fold behind a control that names how many lines there are', () => {
    const args = Object.fromEntries(
      Array.from({ length: COLLAPSED_ARG_LINES + 4 }, (_, index) => [
        `key${index}`,
        `value${index}`,
      ]),
    );
    const lines = argsText(args).split('\n').length;
    expect(lines).toBeGreaterThan(COLLAPSED_ARG_LINES);
    renderPanel(<ToolPayload args={args} output="ok" />);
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

  it('offers Load full with the whole’s size, reads nothing until pressed, and the answer replaces both halves', async () => {
    const loader = jest
      .fn<ReturnType<ToolPayloadLoader>, Parameters<ToolPayloadLoader>>()
      .mockResolvedValue({ args: { path: 'big.txt' }, output: WHOLE_OUTPUT, full: true });
    renderPanel(<ToolPayload {...preview()} />, loader);

    const load = screen.getByTestId('tool-payload-load-full');
    expect(load).toHaveTextContent('Load full (11 KB)');
    expect(loader).not.toHaveBeenCalled();
    // The preview is not what the reader copies: the whole is.
    expect(screen.getByTestId('tool-payload-output-copy')).toBeDisabled();

    fireEvent.click(load);
    await waitFor(() => expect(screen.queryByTestId('tool-payload-load-full')).toBeNull());
    expect(loader).toHaveBeenCalledTimes(1);
    expect(loader).toHaveBeenCalledWith('call_read_1');

    expect(screen.getByTestId('tool-payload-args-text').textContent).toBe(
      JSON.stringify({ path: 'big.txt' }, null, 2),
    );
    expect(screen.getByTestId('tool-payload-output-text')).toHaveTextContent(WHOLE_OUTPUT.trim());
    expect(screen.queryByTestId('tool-payload-gone')).toBeNull();

    const copy = screen.getByTestId('tool-payload-output-copy');
    expect(copy).toBeEnabled();
    fireEvent.click(copy);
    expect(mockCopy).toHaveBeenCalledWith(WHOLE_OUTPUT, { format: 'text/plain' });
  });

  it('says so under what it kept when the store no longer holds the whole output', async () => {
    const loader = jest
      .fn<ReturnType<ToolPayloadLoader>, Parameters<ToolPayloadLoader>>()
      .mockResolvedValue({ args: { path: 'notes.txt' }, output: PREVIEW_OUTPUT, full: false });
    renderPanel(<ToolPayload {...preview()} />, loader);
    fireEvent.click(screen.getByTestId('tool-payload-load-full'));
    expect(await screen.findByTestId('tool-payload-gone')).toHaveTextContent(
      'The spilled output is gone; this is what the row kept',
    );
    expect(screen.getByTestId('tool-payload-output-text')).toHaveTextContent('xxxxx');
  });

  it('shows the refusal the loader gave under the control, and the preview stays', async () => {
    const loader = jest
      .fn<ReturnType<ToolPayloadLoader>, Parameters<ToolPayloadLoader>>()
      .mockRejectedValue(new Error('session `notes@staging` holds no tool call `call_read_1`'));
    renderPanel(<ToolPayload {...preview()} />, loader);
    fireEvent.click(screen.getByTestId('tool-payload-load-full'));
    const refusal = await screen.findByTestId('tool-payload-refusal');
    expect(refusal).toHaveTextContent('holds no tool call `call_read_1`');
    expect(refusal).toHaveAttribute('role', 'alert');
    expect(screen.getByTestId('tool-payload-output-text')).toHaveTextContent('xxxxx');
    // One press is not the end of it: the control is still there to try again.
    expect(screen.getByTestId('tool-payload-load-full')).toBeEnabled();
  });

  it('falls back to the host’s own sentence when the loader refuses without words', async () => {
    const loader = jest
      .fn<ReturnType<ToolPayloadLoader>, Parameters<ToolPayloadLoader>>()
      .mockRejectedValue(new Error(''));
    renderPanel(<ToolPayload {...preview()} />, loader);
    fireEvent.click(screen.getByTestId('tool-payload-load-full'));
    expect(await screen.findByTestId('tool-payload-refusal')).toHaveTextContent(
      "Couldn't load the full tool call.",
    );
  });

  it('says Loading while the loader is out, and the control comes back after it answers', async () => {
    let settle: (value: ToolPayloadFull) => void = () => undefined;
    const loader = jest.fn<ReturnType<ToolPayloadLoader>, Parameters<ToolPayloadLoader>>(
      () =>
        new Promise<ToolPayloadFull>((done) => {
          settle = done;
        }),
    );
    renderPanel(<ToolPayload {...preview()} />, loader);
    fireEvent.click(screen.getByTestId('tool-payload-load-full'));
    expect(screen.getByTestId('tool-payload-load-full')).toHaveTextContent('Loading...');
    expect(screen.getByTestId('tool-payload-load-full')).toBeDisabled();
    await act(async () => settle({ output: 'the whole output\n' }));
    await waitFor(() => expect(screen.queryByTestId('tool-payload-load-full')).toBeNull());
    expect(screen.getByTestId('tool-payload-output-text')).toHaveTextContent('the whole output');
  });

  it('asks the enclosing part for its stored copy when no loader is given', () => {
    const request = jest.fn();
    render(
      <ToolContentRequestContext.Provider value={request}>
        <ToolContentPendingContext.Provider value={true}>
          <ToolPayload {...preview()} />
        </ToolContentPendingContext.Provider>
      </ToolContentRequestContext.Provider>,
    );
    const load = screen.getByTestId('tool-payload-load-full');
    expect(load).toHaveTextContent('Load full (11 KB)');
    fireEvent.click(load);
    expect(request).toHaveBeenCalledTimes(1);
    // The control goes: the part itself now says it is loading, and reloads with the whole copy.
    expect(screen.queryByTestId('tool-payload-load-full')).toBeNull();
  });

  it('offers no control when the part names nothing to read or the host has no way to read it', () => {
    renderPanel(<ToolPayload {...preview({ payloadRef: '' })} />, jest.fn());
    expect(screen.queryByTestId('tool-payload-load-full')).toBeNull();
    renderPanel(<ToolPayload {...preview()} />, null);
    expect(screen.queryByTestId('tool-payload-load-full')).toBeNull();
    renderPanel(<ToolPayload {...preview({ truncated: false })} />, jest.fn());
    expect(screen.queryByTestId('tool-payload-load-full')).toBeNull();
  });

  it('keeps a row’s output out of the panel when its files are drawn elsewhere', () => {
    renderPanel(<ToolPayload {...preview({ hideOutput: true })} />, jest.fn());
    expect(screen.getByTestId('tool-payload-args-text')).toBeInTheDocument();
    expect(screen.queryByTestId('tool-payload-output')).toBeNull();
    expect(screen.queryByTestId('tool-payload-output-copy')).toBeNull();
  });

  it('copies the output as plain text, and the button says it did', () => {
    jest.useFakeTimers();
    renderPanel(<ToolPayload args={null} output={'     1| 412 passed\n     2| all green\n'} />);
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

  it('draws nothing for a call with no arguments, no output and nothing to load', () => {
    const { container } = renderPanel(<ToolPayload args={{}} output="" />);
    expect(container).toBeEmptyDOMElement();
  });
});
