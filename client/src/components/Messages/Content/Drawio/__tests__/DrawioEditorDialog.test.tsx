import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import DrawioEditorDialog from '../DrawioEditorDialog';

const MXFILE =
  '<mxfile host="app.diagrams.net"><diagram id="d1" name="Page-1"><mxGraphModel><root><mxCell id="0" /></root></mxGraphModel></diagram></mxfile>';
const EDITED =
  '<mxfile host="app.diagrams.net"><diagram id="d1" name="Page-1"><mxGraphModel><root><mxCell id="2" value="New" /></root></mxGraphModel></diagram></mxfile>';

const mockSave = jest.fn();

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
}));

jest.mock('~/data-provider', () => ({
  useSaveDrawioDiagram: () => ({ mutateAsync: mockSave, isLoading: false }),
}));

jest.mock('@librechat/client', () => {
  const ReactActual = jest.requireActual<typeof import('react')>('react');
  return {
    ...jest.requireActual('@librechat/client'),
    OGDialog: ({ open, children }: { open: boolean; children: React.ReactNode }) =>
      open ? <div data-testid="drawio-dialog">{children}</div> : null,
    OGDialogContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
    OGDialogTitle: ({ children }: { children: React.ReactNode }) =>
      ReactActual.createElement('h2', null, children),
  };
});

function editorFrame(): HTMLIFrameElement {
  return screen.getByTestId('drawio-editor-frame') as HTMLIFrameElement;
}

function fromEditor(payload: Record<string, unknown>) {
  act(() => {
    window.dispatchEvent(
      new MessageEvent('message', {
        data: JSON.stringify(payload),
        source: editorFrame().contentWindow as Window,
      }),
    );
  });
}

function postMessageSpy() {
  return jest
    .spyOn(editorFrame().contentWindow as Window, 'postMessage')
    .mockImplementation(() => {});
}

function sent(spy: jest.SpyInstance): Array<Record<string, unknown>> {
  return spy.mock.calls.map(([raw]) => JSON.parse(String(raw)) as Record<string, unknown>);
}

const renderDialog = (over: Partial<React.ComponentProps<typeof DrawioEditorDialog>> = {}) => {
  const onOpenChange = jest.fn();
  const onSaved = jest.fn();
  render(
    <DrawioEditorDialog
      open
      onOpenChange={onOpenChange}
      xml={MXFILE}
      title="a flow"
      conversationId="c1"
      messageId="m1"
      onSaved={onSaved}
      {...over}
    />,
  );
  return { onOpenChange, onSaved };
};

describe('DrawioEditorDialog', () => {
  beforeEach(() => {
    mockSave.mockReset();
  });

  it('frames the vendored editor in embed mode, offline', () => {
    renderDialog();
    const src = editorFrame().getAttribute('src') ?? '';
    expect(src.startsWith('drawio/index.html?')).toBe(true);
    expect(src).toContain('embed=1');
    expect(src).toContain('proto=json');
    expect(src).toContain('offline=1');
  });

  it('loads the diagram when the editor announces itself, and not before', () => {
    renderDialog();
    const spy = postMessageSpy();
    expect(spy).not.toHaveBeenCalled();

    fromEditor({ event: 'init' });
    expect(sent(spy)).toEqual([{ action: 'load', autosave: 1, xml: MXFILE }]);
    expect(editorFrame()).toHaveAttribute('data-ready', 'yes');
  });

  it('treats the editor echo as an echo, not an edit', async () => {
    mockSave.mockResolvedValue({ conversationId: 'c1', messageId: 'm1' });
    const { onSaved } = renderDialog();
    fromEditor({ event: 'init' });
    fromEditor({ event: 'load', xml: '<mxfile>different</mxfile>' });

    fireEvent.click(screen.getByTestId('drawio-save'));
    await waitFor(() => expect(mockSave).toHaveBeenCalled());
    expect(mockSave.mock.calls[0][0]).toMatchObject({ xml: MXFILE, previous: MXFILE });
    expect(onSaved).toHaveBeenCalledWith(MXFILE);
  });

  it('saves the autosaved document back over the diagram it opened with', async () => {
    mockSave.mockResolvedValue({ conversationId: 'c1', messageId: 'm1' });
    const { onOpenChange, onSaved } = renderDialog();
    fromEditor({ event: 'init' });
    fromEditor({ event: 'autosave', xml: EDITED });

    fireEvent.click(screen.getByTestId('drawio-save'));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(EDITED));
    expect(mockSave).toHaveBeenCalledWith({
      conversationId: 'c1',
      messageId: 'm1',
      previous: MXFILE,
      xml: EDITED,
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('refuses to save a document that is not a diagram, and says so', async () => {
    renderDialog();
    fromEditor({ event: 'init' });
    fromEditor({ event: 'autosave', xml: '<mxfile><diagram>' });
    fireEvent.click(screen.getByTestId('drawio-save'));
    await waitFor(() => expect(screen.getByRole('alert')).toBeInTheDocument());
    expect(mockSave).not.toHaveBeenCalled();
  });

  it('shows the failure when the server refuses the save', async () => {
    mockSave.mockRejectedValue(new Error('this message holds no draw.io diagram'));
    const { onOpenChange } = renderDialog();
    fromEditor({ event: 'init' });
    fromEditor({ event: 'autosave', xml: EDITED });
    fireEvent.click(screen.getByTestId('drawio-save'));
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent('this message holds no draw.io diagram'),
    );
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it('closes on the editor exit event', () => {
    const { onOpenChange } = renderDialog();
    fromEditor({ event: 'exit' });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('asks the editor for a PNG and downloads what it answers', () => {
    const click = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    renderDialog();
    const spy = postMessageSpy();
    fireEvent.click(screen.getByTestId('drawio-export-png'));
    expect(sent(spy)).toEqual([{ action: 'export', format: 'xmlpng', xml: MXFILE }]);

    fromEditor({
      event: 'export',
      format: 'xmlpng',
      data: 'data:image/png;base64,AAAA',
    });
    expect(click).toHaveBeenCalled();
  });

  it('asks for an SVG export too', () => {
    renderDialog();
    const spy = postMessageSpy();
    fireEvent.click(screen.getByTestId('drawio-export-svg'));
    expect(sent(spy)).toEqual([{ action: 'export', format: 'xmlsvg', xml: MXFILE }]);
  });

  it('downloads the .drawio file without the editor in the loop', () => {
    const createUrl = jest.fn(() => 'blob:diagram');
    const click = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    Object.defineProperty(URL, 'createObjectURL', { value: createUrl, writable: true });
    Object.defineProperty(URL, 'revokeObjectURL', { value: jest.fn(), writable: true });

    renderDialog();
    fromEditor({ event: 'init' });
    fromEditor({ event: 'autosave', xml: EDITED });
    fireEvent.click(screen.getByTestId('drawio-export-xml'));
    expect(createUrl).toHaveBeenCalled();
    expect(click).toHaveBeenCalled();
  });

  it('offers no Save where there is no message to write into', () => {
    renderDialog({ conversationId: undefined, messageId: undefined });
    expect(screen.queryByTestId('drawio-save')).not.toBeInTheDocument();
  });

  it('closes from its own button', () => {
    const { onOpenChange } = renderDialog();
    fireEvent.click(screen.getByTestId('drawio-close'));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
