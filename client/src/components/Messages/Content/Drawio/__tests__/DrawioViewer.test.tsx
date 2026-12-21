import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import DrawioViewer from '../DrawioViewer';

const MXFILE =
  '<mxfile host="app.diagrams.net"><diagram id="d1" name="Page-1"><mxGraphModel><root><mxCell id="0" /></root></mxGraphModel></diagram></mxfile>';

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
}));

function frame(): HTMLIFrameElement {
  return screen.getByTestId('drawio-frame') as HTMLIFrameElement;
}

function postMessageSpy() {
  return jest.spyOn(frame().contentWindow as Window, 'postMessage').mockImplementation(() => {});
}

function fromViewer(payload: Record<string, unknown>) {
  act(() => {
    window.dispatchEvent(
      new MessageEvent('message', {
        data: JSON.stringify({ source: 'drawio-viewer', ...payload }),
        source: frame().contentWindow as Window,
      }),
    );
  });
}

function sent(spy: jest.SpyInstance): Array<Record<string, unknown>> {
  return spy.mock.calls.map(([raw]) => JSON.parse(String(raw)) as Record<string, unknown>);
}

describe('DrawioViewer', () => {
  it('frames the vendored viewer page', () => {
    render(<DrawioViewer xml={MXFILE} />);
    expect(frame().getAttribute('src')).toBe('drawio/viewer.html');
    expect(screen.getByTestId('drawio-viewer')).toBeInTheDocument();
  });

  it('sends the diagram once the frame is listening, and not before', () => {
    render(<DrawioViewer xml={MXFILE} />);
    const spy = postMessageSpy();
    expect(spy).not.toHaveBeenCalled();

    fromViewer({ type: 'ready' });
    expect(sent(spy)).toEqual([{ source: 'librechat', type: 'load', xml: MXFILE, dark: false }]);
  });

  it('sends the diagram again when the saved one replaces it', () => {
    const { rerender } = render(<DrawioViewer xml={MXFILE} />);
    const spy = postMessageSpy();
    fromViewer({ type: 'ready' });
    spy.mockClear();

    rerender(<DrawioViewer xml={'<mxGraphModel><root /></mxGraphModel>'} />);
    expect(sent(spy)).toEqual([
      {
        source: 'librechat',
        type: 'load',
        xml: '<mxGraphModel><root /></mxGraphModel>',
        dark: false,
      },
    ]);
  });

  it('ignores messages from anything but its own frame', () => {
    render(<DrawioViewer xml={MXFILE} />);
    const spy = postMessageSpy();
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          data: JSON.stringify({ source: 'drawio-viewer', type: 'ready' }),
          source: window,
        }),
      );
    });
    expect(spy).not.toHaveBeenCalled();
  });

  it('drives zoom through the frame and shows the scale it reports', () => {
    render(<DrawioViewer xml={MXFILE} />);
    const spy = postMessageSpy();
    fromViewer({ type: 'ready' });
    fromViewer({ type: 'scale', scale: 1.5 });
    expect(screen.getByTestId('drawio-zoom-level')).toHaveTextContent('150%');

    fireEvent.click(screen.getByTestId('drawio-zoom-in'));
    fireEvent.click(screen.getByTestId('drawio-zoom-out'));
    fireEvent.click(screen.getByTestId('drawio-zoom-reset'));
    expect(sent(spy).filter((msg) => msg.type === 'zoom')).toEqual([
      { source: 'librechat', type: 'zoom', action: 'in' },
      { source: 'librechat', type: 'zoom', action: 'out' },
      { source: 'librechat', type: 'zoom', action: 'reset' },
    ]);
  });

  it('reports a render failure the frame names', () => {
    const onError = jest.fn();
    render(<DrawioViewer xml={MXFILE} onError={onError} />);
    fromViewer({ type: 'error', message: 'the diagram did not render' });
    expect(onError).toHaveBeenCalledWith('the diagram did not render');
    expect(screen.getByRole('alert')).toHaveTextContent('the diagram did not render');
  });
});
