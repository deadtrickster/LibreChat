import React from 'react';
import { render, screen } from '@testing-library/react';
import { FilesHostProvider } from '@librechat/chat/react';
import type { TAttachment } from 'librechat-data-provider';
import type { FilesHost } from '@librechat/chat/react';
import { classifyAttachment, renderAttachmentArtifact } from '../attachmentHost';
import Attachment from '../Attachment';
import '~/Providers/MessagePartsHostContext';
import '../renderers';

jest.mock('~/components/Chat/Messages/Content/Stl/StlAttachmentCard', () => ({
  __esModule: true,
  default: ({ attachment }: { attachment: { filename?: string } }) => (
    <div data-testid="stl-card-stub">{attachment.filename}</div>
  ),
}));

jest.mock('~/hooks', () => ({ useLocalize: () => (key: string) => key }));

jest.mock('../LogLink', () => ({
  useAttachmentLink: () => ({ handleDownload: jest.fn() }),
}));

jest.mock('~/utils/artifacts', () => ({
  ...jest.requireActual('~/utils/artifacts'),
  detectArtifactTypeFromFile: jest.fn((file: { filename?: string }) =>
    file?.filename === 'index.html' ? 'text/html' : null,
  ),
}));

const filesHost: FilesHost = {
  renderEndpointIcon: () => null,
  useDeleteFile: () => () => undefined,
  getPreviewUrl: () => undefined,
  useAttachmentDownload: () => () => undefined,
  useAttachmentPreview: () => ({ status: 'ready' }),
  useKnownFiles: () => [],
  classifyAttachment,
  renderAttachmentArtifact,
};

/* `TAttachment['type']` is the tool name, so a MIME string needs the cast through unknown. */
const attachment = (overrides: Record<string, unknown> = {}): TAttachment =>
  ({
    file_id: 'stl-1',
    filename: 'bracket.stl',
    filepath: '/api/files/code/c1/stl-1',
    type: 'application/octet-stream',
    bytes: 4096,
    user: 'user-1',
    source: 'local',
    ...overrides,
  }) as unknown as TAttachment;

const renderAttachment = (item: TAttachment) =>
  render(
    <FilesHostProvider host={filesHost}>
      <Attachment attachment={item} />
    </FilesHostProvider>,
  );

describe('STL attachments route to the 3D viewer', () => {
  it('classifies an .stl tool result as the stl viewer', () => {
    expect(classifyAttachment(attachment())).toEqual({ kind: 'stl' });
    expect(classifyAttachment(attachment({ filename: 'model.STL', type: '' }))).toEqual({
      kind: 'stl',
    });
    expect(
      classifyAttachment(attachment({ filename: 'notes.txt', type: 'text/plain' })),
    ).toBeNull();
  });

  it('renders the viewer card for an stl attachment', () => {
    renderAttachment(attachment());
    expect(screen.getByTestId('stl-card-stub')).toHaveTextContent('bracket.stl');
  });

  it('leaves an svg tool result on the artifact panel', () => {
    renderAttachment(attachment({ filename: 'logo.svg', type: 'image/svg+xml', text: '<svg />' }));
    expect(screen.queryByTestId('stl-card-stub')).not.toBeInTheDocument();
  });
});
