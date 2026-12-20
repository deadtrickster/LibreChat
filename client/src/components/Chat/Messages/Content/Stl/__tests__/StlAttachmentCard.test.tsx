import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { TAttachment } from 'librechat-data-provider';
import StlAttachmentCard from '../StlAttachmentCard';
import { STL_MAX_BYTES } from '~/utils/stl';
import { clearStlThumbnails, getStlThumbnail } from '../thumbnails';

const mockVisibility = { current: true };
const mockBlobRefetch = jest.fn();
const mockDownload = jest.fn();

jest.mock('../StlViewer', () => {
  const ReactActual = jest.requireActual<typeof import('react')>('react');
  function MockStlViewer(props: {
    wireframe?: boolean;
    onThumbnail?: (dataUrl: string | null) => void;
  }) {
    const { onThumbnail } = props;
    ReactActual.useEffect(() => {
      onThumbnail?.('data:image/png;base64,thumb');
    }, [onThumbnail]);
    return ReactActual.createElement('div', {
      'data-testid': 'stl-viewer',
      'data-wireframe': String(props.wireframe === true),
    });
  }
  return { __esModule: true, default: MockStlViewer };
});

jest.mock('../useInView', () => ({
  useInView: () => [{ current: null }, mockVisibility.current],
}));

jest.mock('~/components/Chat/Messages/Content/Parts/LogLink', () => ({
  useAttachmentLink: () => ({ handleDownload: mockDownload }),
}));

jest.mock('~/data-provider', () => ({
  useFilePreviewBlob: () => ({ refetch: mockBlobRefetch }),
  useFileDownload: () => ({ refetch: jest.fn() }),
  useSharedFileDownload: () => ({ refetch: jest.fn() }),
}));

/** English text with `{{0}}`-style options filled in, as i18next renders it. */
jest.mock('~/hooks/AuthContext', () => ({
  AuthContext: jest.requireActual<typeof import('react')>('react').createContext(undefined),
}));

jest.mock('~/hooks', () => ({
  useLocalize:
    () =>
    (key: string, options?: Record<string, string>): string => {
      const english = jest.requireActual<Record<string, string>>('~/locales/en/translation.json');
      const template = english[key] ?? key;
      return options
        ? template.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(options[name] ?? ''))
        : template;
    },
}));

jest.mock('~/utils', () => ({
  cn: (...classes: Array<string | false | null | undefined>) => classes.filter(Boolean).join(' '),
  logger: { error: jest.fn(), warn: jest.fn(), log: jest.fn() },
}));

jest.mock('@librechat/client', () => ({
  OGDialog: ({ open, children }: React.PropsWithChildren<{ open: boolean }>) =>
    open ? <div data-testid="stl-dialog">{children}</div> : null,
  OGDialogContent: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
  OGDialogTitle: ({ children }: React.PropsWithChildren) => <h2>{children}</h2>,
  OGDialogDescription: ({ children }: React.PropsWithChildren) => <p>{children}</p>,
}));

const triangle = (offset = 0): [number, number, number][] => [
  [offset, 0, 0],
  [offset + 40, 0, 0],
  [offset, 20.5, 12],
];

/** A binary STL of the given triangles, as the browser receives it. */
function binaryStlBlob(triangles: Array<[number, number, number][]>): Blob {
  const buffer = new ArrayBuffer(84 + triangles.length * 50);
  const view = new DataView(buffer);
  view.setUint32(80, triangles.length, true);
  triangles.forEach((vertices, index) => {
    const base = 84 + index * 50;
    vertices.forEach((vertex, vertexIndex) => {
      const offset = base + 12 + vertexIndex * 12;
      view.setFloat32(offset, vertex[0], true);
      view.setFloat32(offset + 4, vertex[1], true);
      view.setFloat32(offset + 8, vertex[2], true);
    });
  });
  return new Blob([buffer], { type: 'application/octet-stream' });
}

const stlAttachment = (overrides: Partial<TAttachment> = {}): TAttachment =>
  ({
    file_id: 'stl-1',
    filename: 'bracket.stl',
    filepath: '/api/files/code/c1/stl-1',
    type: 'application/octet-stream',
    bytes: 2048,
    user: 'user-1',
    source: 'local',
    ...overrides,
  }) as TAttachment;

const renderCard = (attachment: TAttachment) =>
  render(<StlAttachmentCard attachment={attachment} />);

const readyBlob = (triangles = [triangle()]) =>
  mockBlobRefetch.mockResolvedValue({ data: binaryStlBlob(triangles) });

beforeEach(() => {
  mockVisibility.current = true;
  clearStlThumbnails();
  mockBlobRefetch.mockReset();
  mockDownload.mockReset();
});

describe('StlAttachmentCard', () => {
  it('shows the filename, bounding box in millimetres and triangle count', async () => {
    readyBlob([triangle(), triangle()]);
    renderCard(stlAttachment());

    expect(screen.getByText('bracket.stl')).toBeInTheDocument();
    expect(await screen.findByTestId('stl-dimensions')).toHaveTextContent('40.0 × 20.5 × 12.0 mm');
    expect(screen.getByTestId('stl-triangles')).toHaveTextContent('2 triangles');
  });

  it('downloads the file from the card', async () => {
    readyBlob();
    renderCard(stlAttachment());

    fireEvent.click(await screen.findByRole('button', { name: /Download bracket\.stl/i }));
    expect(mockDownload).toHaveBeenCalledTimes(1);
  });

  it('toggles wireframe on the viewer', async () => {
    readyBlob();
    renderCard(stlAttachment());

    const toggle = await screen.findByRole('button', { name: 'Wireframe' });
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    expect(await screen.findByTestId('stl-viewer')).toHaveAttribute('data-wireframe', 'false');

    fireEvent.click(toggle);

    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('stl-viewer')).toHaveAttribute('data-wireframe', 'true');
  });

  it('opens the model full screen in a dialog', async () => {
    readyBlob();
    renderCard(stlAttachment());

    const fullscreen = await screen.findByRole('button', { name: 'Fullscreen' });
    await waitFor(() => expect(fullscreen).toBeEnabled());
    fireEvent.click(fullscreen);

    const dialog = screen.getByTestId('stl-dialog');
    expect(dialog).toHaveTextContent('bracket.stl');
    expect(within(dialog).getByTestId('stl-viewer')).toBeInTheDocument();
  });

  it('refuses a file over the size cap without fetching its bytes', async () => {
    readyBlob();
    renderCard(stlAttachment({ bytes: STL_MAX_BYTES + 1 }));

    const error = await screen.findByTestId('stl-error');
    expect(error).toHaveAttribute('data-code', 'too_large');
    expect(
      screen.getByText('This STL file is too large to view here (limit 50 MB)'),
    ).toBeInTheDocument();
    expect(mockBlobRefetch).not.toHaveBeenCalled();
    expect(screen.queryByTestId('stl-viewer')).not.toBeInTheDocument();
  });

  it('refuses a download whose bytes are over the size cap when the record had no size', async () => {
    mockBlobRefetch.mockResolvedValue({
      data: { size: STL_MAX_BYTES + 1, arrayBuffer: jest.fn() },
    });
    renderCard(stlAttachment({ bytes: undefined }));

    const error = await screen.findByTestId('stl-error');
    expect(error).toHaveAttribute('data-code', 'too_large');
    expect(screen.queryByTestId('stl-viewer')).not.toBeInTheDocument();
  });

  it('shows an error for a model over the triangle cap', async () => {
    // 500,001 degenerate triangles are refused before any geometry is built.
    const count = 500_001;
    const buffer = new ArrayBuffer(84 + count * 50);
    new DataView(buffer).setUint32(80, count, true);
    mockBlobRefetch.mockResolvedValue({ data: new Blob([buffer]) });
    renderCard(stlAttachment());

    const error = await screen.findByTestId('stl-error');
    expect(error).toHaveAttribute('data-code', 'too_many_triangles');
    expect(screen.queryByTestId('stl-viewer')).not.toBeInTheDocument();
  });

  it('caches the rendered frame as the card thumbnail', async () => {
    readyBlob();
    renderCard(stlAttachment());

    await waitFor(() =>
      expect(screen.getByTestId('stl-thumbnail')).toHaveAttribute(
        'src',
        'data:image/png;base64,thumb',
      ),
    );
    expect(getStlThumbnail('stl-1')).toBe('data:image/png;base64,thumb');
  });

  it('reports a loading state while the bytes are in flight', async () => {
    let resolve: (value: { data: Blob }) => void = () => undefined;
    mockBlobRefetch.mockReturnValue(
      new Promise<{ data: Blob }>((r) => {
        resolve = r;
      }),
    );
    renderCard(stlAttachment());
    expect(screen.getByTestId('stl-loading')).toBeInTheDocument();

    await act(async () => {
      resolve({ data: binaryStlBlob([triangle()]) });
    });
    await waitFor(() => expect(screen.queryByTestId('stl-loading')).not.toBeInTheDocument());
  });
});
