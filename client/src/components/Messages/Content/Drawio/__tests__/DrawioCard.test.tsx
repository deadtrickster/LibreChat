import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { MessageContext } from '@librechat/chat/react';
import DrawioCard from '../DrawioCard';

const MXFILE =
  '<mxfile host="app.diagrams.net"><diagram id="d1" name="Page-1"><mxGraphModel><root><mxCell id="0" /></root></mxGraphModel></diagram></mxfile>';

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
}));

jest.mock('../DrawioEditorDialog', () => {
  const ReactActual = jest.requireActual<typeof import('react')>('react');
  return {
    __esModule: true,
    default: ({ open, xml }: { open: boolean; xml: string }) =>
      open
        ? ReactActual.createElement('div', {
            'data-testid': 'drawio-editor-dialog',
            'data-xml': xml,
          })
        : null,
  };
});

/* A diagram in a message is drawn by the selectable view, which needs the store; its own
 * tests are in selection/__tests__/surfaces.test.tsx. Here it is the plain viewer. */
jest.mock('../DrawioSelectView', () => {
  const ReactActual = jest.requireActual<typeof import('react')>('react');
  const Viewer = jest.requireActual('../DrawioViewer').default;
  return {
    __esModule: true,
    default: ({ xml }: { xml: string }) => ReactActual.createElement(Viewer, { xml }),
  };
});

function inMessage(ui: React.ReactElement, over: Record<string, unknown> = {}) {
  return (
    <MessageContext.Provider
      value={{ messageId: 'm1', conversationId: 'c1', isExpanded: true, ...over } as never}
    >
      {ui}
    </MessageContext.Provider>
  );
}

describe('DrawioCard', () => {
  it('draws a valid diagram in the viewer', () => {
    render(inMessage(<DrawioCard xml={MXFILE} />));
    expect(screen.getByTestId('drawio-viewer')).toBeInTheDocument();
    expect(screen.getByTestId('drawio-frame')).toBeInTheDocument();
  });

  it('opens the editor on the diagram it is showing', () => {
    render(inMessage(<DrawioCard xml={MXFILE} />));
    fireEvent.click(screen.getByTestId('drawio-edit'));
    const dialog = screen.getByTestId('drawio-editor-dialog');
    expect(dialog).toHaveAttribute('data-xml', MXFILE);
  });

  it('offers no editor without a message to save into', () => {
    render(<DrawioCard xml={MXFILE} editable={false} />);
    expect(screen.queryByTestId('drawio-edit')).not.toBeInTheDocument();
  });

  it('shows the source instead of the drawing on request', () => {
    render(inMessage(<DrawioCard xml={MXFILE} />));
    fireEvent.click(screen.getByTestId('drawio-toggle-source'));
    expect(screen.getByTestId('drawio-source')).toHaveTextContent(MXFILE);
    expect(screen.queryByTestId('drawio-frame')).not.toBeInTheDocument();
  });

  it('says why a broken diagram is broken, and offers its source', () => {
    render(inMessage(<DrawioCard xml={'<mxfile><diagram><mxGraphModel></diagram></mxfile>'} />));
    expect(screen.getByTestId('drawio-card')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(screen.queryByTestId('drawio-frame')).not.toBeInTheDocument();
    expect(screen.getByTestId('drawio-invalid-reason')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('drawio-toggle-source'));
    expect(screen.getByTestId('drawio-source')).toBeInTheDocument();
  });

  it('calls a diagram still arriving a drawing, not a failure', () => {
    render(inMessage(<DrawioCard xml={'<mxfile><diagram><mxGraphModel>'} />));
    expect(screen.getByTestId('drawio-card')).toHaveTextContent('com_ui_drawio_drawing');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByTestId('drawio-source')).toBeInTheDocument();
  });

  it('downloads the diagram as a .drawio file', () => {
    const createUrl = jest.fn(() => 'blob:diagram');
    const revoke = jest.fn();
    const click = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    Object.defineProperty(URL, 'createObjectURL', { value: createUrl, writable: true });
    Object.defineProperty(URL, 'revokeObjectURL', { value: revoke, writable: true });

    render(inMessage(<DrawioCard xml={MXFILE} title="a flow" />));
    fireEvent.click(screen.getByTestId('drawio-download'));
    expect(createUrl).toHaveBeenCalled();
    expect(click).toHaveBeenCalled();
  });

  it('lets a file-backed diagram hand its own download to the card', () => {
    const onDownload = jest.fn();
    render(<DrawioCard xml={MXFILE} editable={false} onDownload={onDownload} />);
    fireEvent.click(screen.getByTestId('drawio-download'));
    expect(onDownload).toHaveBeenCalled();
  });
});
