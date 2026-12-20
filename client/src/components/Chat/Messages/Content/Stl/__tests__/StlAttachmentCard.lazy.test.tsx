import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import type { TAttachment } from 'librechat-data-provider';

/** Counts how many times the 3D module has been imported; 0 until the lazy chunk loads. */
let mockViewerModuleLoads = 0;
const mockVisibility = { current: true };
const mockBlobRefetch = jest.fn();

jest.mock('../StlViewer', () => {
  mockViewerModuleLoads += 1;
  const ReactActual = jest.requireActual<typeof import('react')>('react');
  return {
    __esModule: true,
    default: () => ReactActual.createElement('div', { 'data-testid': 'stl-viewer' }),
  };
});

jest.mock('../useInView', () => ({
  useInView: () => [{ current: null }, mockVisibility.current],
}));

jest.mock('~/components/Chat/Messages/Content/Parts/LogLink', () => ({
  useAttachmentLink: () => ({ handleDownload: jest.fn() }),
}));

jest.mock('~/data-provider', () => ({
  useFilePreviewBlob: () => ({ refetch: mockBlobRefetch }),
  useFileDownload: () => ({ refetch: jest.fn() }),
  useSharedFileDownload: () => ({ refetch: jest.fn() }),
}));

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
  logger: { error: jest.fn(), warn: jest.fn(), log: jest.fn() },
}));

jest.mock('@librechat/client', () => ({
  OGDialog: ({ open, children }: React.PropsWithChildren<{ open: boolean }>) =>
    open ? <div>{children}</div> : null,
  OGDialogContent: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
  OGDialogTitle: ({ children }: React.PropsWithChildren) => <h2>{children}</h2>,
  OGDialogDescription: ({ children }: React.PropsWithChildren) => <p>{children}</p>,
}));

import StlAttachmentCard from '../StlAttachmentCard';

function binaryStlBlob(): Blob {
  const buffer = new ArrayBuffer(84 + 50);
  const view = new DataView(buffer);
  view.setUint32(80, 1, true);
  [0, 1, 2].forEach((vertex) => {
    const offset = 84 + 12 + vertex * 12;
    view.setFloat32(offset, vertex * 10, true);
    view.setFloat32(offset + 8, vertex * 5, true);
  });
  return new Blob([buffer]);
}

const attachment = (overrides: Partial<TAttachment> = {}): TAttachment =>
  ({
    file_id: 'lazy-1',
    filename: 'part.stl',
    filepath: '/api/files/code/c1/lazy-1',
    type: 'application/octet-stream',
    bytes: 1024,
    user: 'user-1',
    source: 'local',
    ...overrides,
  }) as TAttachment;

describe('StlAttachmentCard lazy 3D chunk', () => {
  it('never imports the 3D module for a file it cannot read', async () => {
    mockBlobRefetch.mockResolvedValue({ data: new Blob(['not an stl']) });
    render(<StlAttachmentCard attachment={attachment({ file_id: 'bad' })} />);

    expect(await screen.findByTestId('stl-error')).toHaveAttribute('data-code', 'malformed');
    expect(mockViewerModuleLoads).toBe(0);
  });

  it('imports the 3D module only once the model is ready and the card is in view', async () => {
    mockBlobRefetch.mockResolvedValue({ data: binaryStlBlob() });
    mockVisibility.current = false;
    const view = render(<StlAttachmentCard attachment={attachment()} />);

    // Parsed and sized, but off screen: nothing of three.js has been fetched yet.
    await waitFor(() => expect(screen.getByTestId('stl-dimensions')).toBeInTheDocument());
    expect(screen.queryByTestId('stl-viewer')).not.toBeInTheDocument();
    expect(mockViewerModuleLoads).toBe(0);

    mockVisibility.current = true;
    view.rerender(<StlAttachmentCard attachment={attachment()} />);

    expect(await screen.findByTestId('stl-viewer')).toBeInTheDocument();
    expect(mockViewerModuleLoads).toBe(1);
  });
});
