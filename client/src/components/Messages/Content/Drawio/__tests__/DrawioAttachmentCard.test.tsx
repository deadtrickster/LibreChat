import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import type { TAttachment } from 'librechat-data-provider';
import DrawioAttachmentCard from '../DrawioAttachmentCard';

const MXFILE =
  '<mxfile host="app.diagrams.net"><diagram id="d1" name="Page-1"><mxGraphModel><root><mxCell id="0" /></root></mxGraphModel></diagram></mxfile>';

const mockFetch = jest.fn();

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
}));

jest.mock('~/hooks/AuthContext', () => ({
  AuthContext: jest.requireActual<typeof import('react')>('react').createContext(undefined),
}));

jest.mock('~/Providers', () => ({
  useMessageContext: () => ({ conversationId: undefined }),
}));

jest.mock('~/Providers/ShareContext', () => ({
  useShareContext: () => ({ shareId: undefined }),
}));

jest.mock('~/data-provider', () => ({
  useFilePreviewBlob: () => ({ refetch: mockFetch }),
}));

jest.mock('~/utils', () => ({
  logger: { error: jest.fn(), warn: jest.fn(), log: jest.fn() },
}));

jest.mock('~/components/Chat/Messages/Content/Parts/LogLink', () => ({
  useAttachmentLink: () => ({ handleDownload: jest.fn() }),
}));

jest.mock('@librechat/chat/components', () => ({
  displayFilename: (name?: string) => name ?? '',
}));

jest.mock('../DrawioViewer', () => {
  const ReactActual = jest.requireActual<typeof import('react')>('react');
  return {
    __esModule: true,
    default: ({ xml }: { xml: string }) =>
      ReactActual.createElement('div', { 'data-testid': 'drawio-viewer', 'data-xml': xml }),
  };
});

const attachment = (over: Record<string, unknown> = {}): TAttachment =>
  ({
    file_id: 'f1',
    filename: 'flow.drawio',
    filepath: '/api/files/u/f1/flow.drawio',
    ...over,
  }) as unknown as TAttachment;

const bytes = (text: string): Uint8Array =>
  Uint8Array.from(Array.from(text, (c) => c.charCodeAt(0)));

/** A PNG carrying a tEXt chunk with the diagram, the way drawio writes one. */
const pngWithDiagram = (): Blob => {
  const u32 = (n: number) => [(n >> 24) & 0xff, (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
  const text = [...bytes('mxfile\0'), ...bytes(encodeURIComponent(MXFILE))];
  return new Blob([
    Uint8Array.from([
      137,
      80,
      78,
      71,
      13,
      10,
      26,
      10,
      ...u32(13),
      ...bytes('IHDR'),
      ...u32(1),
      ...u32(1),
      8,
      6,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      ...u32(text.length),
      ...bytes('tEXt'),
      ...text,
      0,
      0,
      0,
      0,
      ...u32(0),
      ...bytes('IDAT'),
      0,
      0,
      0,
      0,
    ]),
  ]);
};

const svgWithDiagram = (): string =>
  `<svg xmlns="http://www.w3.org/2000/svg" content="${MXFILE.replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}"><g/></svg>`;

describe('DrawioAttachmentCard', () => {
  beforeEach(() => {
    mockFetch.mockReset();
    Object.defineProperty(URL, 'createObjectURL', {
      value: jest.fn(() => 'blob:x'),
      writable: true,
    });
    Object.defineProperty(URL, 'revokeObjectURL', { value: jest.fn(), writable: true });
  });

  it('draws a .drawio file from the text its attachment already carries', async () => {
    render(<DrawioAttachmentCard attachment={attachment({ text: MXFILE })} />);
    await waitFor(() => expect(screen.getByTestId('drawio-viewer')).toBeInTheDocument());
    expect(screen.getByTestId('drawio-viewer')).toHaveAttribute('data-xml', MXFILE);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('draws a .drawio file fetched from its bytes', async () => {
    mockFetch.mockResolvedValue({ data: new Blob([MXFILE], { type: 'application/xml' }) });
    render(<DrawioAttachmentCard attachment={attachment()} />);
    await waitFor(() => expect(screen.getByTestId('drawio-viewer')).toBeInTheDocument());
    expect(screen.getByTestId('drawio-viewer')).toHaveAttribute('data-xml', MXFILE);
  });

  it('draws the diagram a .drawio.png carries inside it', async () => {
    mockFetch.mockResolvedValue({ data: pngWithDiagram() });
    render(<DrawioAttachmentCard attachment={attachment({ filename: 'flow.drawio.png' })} />);
    await waitFor(() => expect(screen.getByTestId('drawio-viewer')).toBeInTheDocument());
    expect(screen.getByTestId('drawio-viewer')).toHaveAttribute('data-xml', MXFILE);
  });

  it('shows a .drawio.png that carries no diagram as the picture it is', async () => {
    mockFetch.mockResolvedValue({
      data: new Blob([Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10])]),
    });
    render(<DrawioAttachmentCard attachment={attachment({ filename: 'plain.drawio.png' })} />);
    await waitFor(() => expect(screen.getByRole('img')).toBeInTheDocument());
    expect(screen.queryByTestId('drawio-viewer')).not.toBeInTheDocument();
  });

  it('draws the diagram a .drawio.svg carries in its content attribute', async () => {
    mockFetch.mockResolvedValue({ data: new Blob([svgWithDiagram()], { type: 'image/svg+xml' }) });
    render(<DrawioAttachmentCard attachment={attachment({ filename: 'flow.drawio.svg' })} />);
    await waitFor(() => expect(screen.getByTestId('drawio-viewer')).toBeInTheDocument());
    expect(screen.getByTestId('drawio-viewer')).toHaveAttribute('data-xml', MXFILE);
  });

  it('offers no editor: a file has nowhere to save into', async () => {
    render(<DrawioAttachmentCard attachment={attachment({ text: MXFILE })} />);
    await waitFor(() => expect(screen.getByTestId('drawio-card')).toBeInTheDocument());
    expect(screen.queryByTestId('drawio-edit')).not.toBeInTheDocument();
  });

  it('says a file is not a diagram when it cannot be read as one', async () => {
    mockFetch.mockResolvedValue({ data: new Blob([''], { type: 'text/plain' }) });
    render(<DrawioAttachmentCard attachment={attachment()} />);
    await waitFor(() => expect(screen.getByText('com_ui_drawio_invalid')).toBeInTheDocument());
  });
});
