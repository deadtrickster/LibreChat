/**
 * @jest-environment jsdom
 */
import React from 'react';
import copy from 'copy-to-clipboard';
import { fireEvent, render, screen } from '@testing-library/react';
import { ToolContentPendingContext } from '../../../react/parts/disclosure';
import { initEnglish } from '../../../__fixtures__/i18n';
import { isError } from '../../../core/parts/output';
import OutputRenderer from '../OutputRenderer';

jest.mock('../CopyButton', () => ({
  __esModule: true,
  default: ({
    onClick,
    className,
    disabled,
  }: {
    onClick: () => void;
    className?: string;
    disabled?: boolean;
  }) => (
    <button
      type="button"
      data-testid="copy-output"
      className={className}
      onClick={onClick}
      disabled={disabled}
    />
  ),
}));

jest.mock('copy-to-clipboard', () => jest.fn());

beforeAll(initEnglish);

jest.mock('../../Markdown', () => ({
  __esModule: true,
  default: ({ content }: { content: string }) => <div data-testid="native-markdown">{content}</div>,
}));

describe('OutputRenderer', () => {
  beforeEach(() => {
    (copy as jest.Mock).mockClear();
  });

  it('pins the copy control to the top corner and keeps text clear of it', () => {
    render(<OutputRenderer text={'First line\nSecond line'} />);

    const copyButton = screen.getByTestId('copy-output');
    expect(copyButton).toHaveClass('absolute', '-inset-e-1', '-top-1');
    expect(copyButton).toHaveClass('no-touch:group-hover/copy:opacity-100');
    expect(copyButton.parentElement).toHaveClass('group/copy', 'relative');
    expect(screen.getByText(/First line/).closest('pre')).toHaveClass('pe-6');
  });

  it('copies original bytes when a code result has been formatted for display', () => {
    const raw = 'stdout:\n{"ok":true}';
    render(<OutputRenderer text={'stdout:\n{\n  "ok": true\n}'} copyText={raw} />);
    fireEvent.click(screen.getByTestId('copy-output'));
    expect(copy).toHaveBeenCalledWith(raw, { format: 'text/plain' });
  });

  it('will not copy a server preview before the stored output arrives', () => {
    render(
      <ToolContentPendingContext.Provider value={true}>
        <OutputRenderer text={'head\n…\ntail'} copyText={'head\n…\ntail'} />
      </ToolContentPendingContext.Provider>,
    );
    const button = screen.getByTestId('copy-output');
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(copy).not.toHaveBeenCalled();
  });

  it('renders long output in full with no show more toggle', () => {
    const text = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join('\n');
    const { unmount } = render(<OutputRenderer text={text} />);
    expect(screen.getByText(/line 1/).textContent?.split('\n')).toHaveLength(30);
    expect(screen.queryByText('Show more')).not.toBeInTheDocument();
    unmount();

    render(<OutputRenderer text={text} variant="terminal" />);
    const pre = screen.getByText(/line 30/);
    expect(pre.textContent).toBe(text);
    expect(pre).toHaveClass('max-h-[18.75rem]', 'overflow-auto');
    expect(screen.queryByText('Show more')).not.toBeInTheDocument();
  });

  it('opens terminal output on its last lines and default output on its first', () => {
    const text = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join('\n');
    const scrollHeight = jest
      .spyOn(HTMLElement.prototype, 'scrollHeight', 'get')
      .mockReturnValue(900);
    try {
      const { unmount } = render(<OutputRenderer text={text} variant="terminal" />);
      expect(screen.getByText(/line 30/).scrollTop).toBe(900);
      unmount();

      render(<OutputRenderer text={text} />);
      expect(screen.getByText(/line 30/).scrollTop).toBe(0);
    } finally {
      scrollHeight.mockRestore();
    }
  });

  it('stops following streamed terminal output once the reader scrolls up', () => {
    const lines = (count: number) =>
      Array.from({ length: count }, (_, i) => `line ${i + 1}`).join('\n');
    const scrollHeight = jest
      .spyOn(HTMLElement.prototype, 'scrollHeight', 'get')
      .mockReturnValue(900);
    const clientHeight = jest
      .spyOn(HTMLElement.prototype, 'clientHeight', 'get')
      .mockReturnValue(300);
    try {
      const { rerender } = render(<OutputRenderer text={lines(30)} variant="terminal" />);
      const pre = screen.getByText(/line 30/);
      expect(pre.scrollTop).toBe(900);

      pre.scrollTop = 100;
      fireEvent.scroll(pre);
      rerender(<OutputRenderer text={lines(40)} variant="terminal" />);
      expect(pre.scrollTop).toBe(100);

      pre.scrollTop = 600;
      fireEvent.scroll(pre);
      rerender(<OutputRenderer text={lines(50)} variant="terminal" />);
      expect(pre.scrollTop).toBe(900);
    } finally {
      scrollHeight.mockRestore();
      clientHeight.mockRestore();
    }
  });

  it('keeps whitespace-only terminal output', () => {
    const { container } = render(<OutputRenderer text={'\n\n'} variant="terminal" />);
    expect(container.querySelector('pre')?.textContent).toBe('\n\n');
  });

  it('keeps segment styling across the full terminal output', () => {
    const out = Array.from({ length: 25 }, (_, i) => `out ${i + 1}`).join('\n') + '\n';
    const err = 'stderr:\nboom\n';
    const trailer = '[exit code: 1]';
    render(
      <OutputRenderer
        text={out + err + trailer}
        variant="terminal"
        segments={[
          { text: out },
          { text: err, className: 'text-status-error' },
          { text: trailer, className: 'text-text-tertiary' },
        ]}
      />,
    );
    const pre = screen.getByText(/out 25/).closest('pre') as HTMLElement;
    const shown = (pre.textContent ?? '').split('\n');
    expect(shown[0]).toBe('out 1');
    expect(pre.textContent).toBe(out + err + trailer);
    expect(screen.getByText(/boom/)).toHaveClass('text-status-error');
    expect(screen.getByText('[exit code: 1]')).toHaveClass('text-text-tertiary');
  });

  it('does not treat text between bracketed prefixes as a tool-call error', () => {
    expect(isError('Error: [agent] unexpected [search] tool call failed: unavailable')).toBe(false);
  });

  describe('markdown output', () => {
    const note = '# shared-model-viewer\n\n- gltf\n- stl\n';

    it('draws a document with the native renderer and keeps its source one switch away', async () => {
      render(<OutputRenderer text={note} format="markdown" />);

      expect((await screen.findByTestId('native-markdown')).textContent).toBe(note.trim());
      expect(screen.getByTestId('tool-output-markdown')).toHaveClass(
        'markdown',
        'markdown-pane',
        'prose',
        'message-content',
      );
      const toggle = screen.getByTestId('tool-output-raw-toggle');
      expect(toggle).toHaveAttribute('aria-pressed', 'false');
      expect(toggle).toHaveTextContent('com_ui_view_raw');

      fireEvent.click(toggle);
      expect(screen.queryByTestId('native-markdown')).not.toBeInTheDocument();
      expect(screen.getByTestId('tool-output-raw-toggle')).toHaveAttribute('aria-pressed', 'true');
      expect(screen.getByTestId('tool-output-raw-toggle')).toHaveTextContent('com_ui_preview');
      expect(screen.getByText(/shared-model-viewer/).closest('pre')).toHaveClass('font-mono');

      fireEvent.click(screen.getByTestId('tool-output-raw-toggle'));
      expect((await screen.findByTestId('native-markdown')).textContent).toBe(note.trim());
    });

    it('copies the original bytes from either view', async () => {
      const raw = '# shared-model-viewer\n\n- gltf\n';
      render(
        <OutputRenderer
          text={'# shared-model-viewer\n\n- gltf'}
          copyText={raw}
          format="markdown"
        />,
      );
      await screen.findByTestId('native-markdown');
      fireEvent.click(screen.getByTestId('copy-output'));
      fireEvent.click(screen.getByTestId('tool-output-raw-toggle'));
      fireEvent.click(screen.getByTestId('copy-output'));
      expect(copy).toHaveBeenNthCalledWith(1, raw, { format: 'text/plain' });
      expect(copy).toHaveBeenNthCalledWith(2, raw, { format: 'text/plain' });
    });

    it('leaves plain output verbatim with no document switch', () => {
      render(<OutputRenderer text={'# not a document\n$ ls -la'} format="plain" />);
      expect(screen.queryByTestId('native-markdown')).not.toBeInTheDocument();
      expect(screen.queryByTestId('tool-output-raw-toggle')).not.toBeInTheDocument();
      expect(screen.getByText(/not a document/).closest('pre')).toBeInTheDocument();
    });

    it('keeps a failed call and raw JSON out of the rendered view', () => {
      const failed = render(
        <OutputRenderer text={'Error processing tool: the read failed'} format="markdown" />,
      );
      expect(screen.queryByTestId('native-markdown')).not.toBeInTheDocument();
      expect(screen.queryByTestId('tool-output-raw-toggle')).not.toBeInTheDocument();
      failed.unmount();

      render(<OutputRenderer text={'{"a":1}'} format="markdown" />);
      expect(screen.queryByTestId('native-markdown')).not.toBeInTheDocument();
      expect(screen.getByText('{', { exact: false }).closest('code')).toHaveClass('language-json');
    });
  });

  /** The server's `completedToolExecutionStatus` counts this shape as a
   *  failure while the run step stays `completed`; the card must agree with
   *  the label the server wrote for the same call. */
  it('treats schema-validation feedback as a failed call', () => {
    expect(
      isError(
        'Error: Tool "slow_echo" input failed schema validation. Missing required fields: text.' +
          "Use this tool's declared arguments.\n Please fix your mistakes.",
      ),
    ).toBe(true);
    expect(isError('Error: something went wrong, then it recovered')).toBe(false);
  });
});
