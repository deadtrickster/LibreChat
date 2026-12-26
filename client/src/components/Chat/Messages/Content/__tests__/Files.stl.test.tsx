import React from 'react';
import { render, screen } from '@testing-library/react';
import { FilesHostProvider } from '@librechat/chat/react';
import type { TMessage } from 'librechat-data-provider';
import type { FilesHost } from '@librechat/chat/react';
import {
  classifyUpload,
  classifyAttachment,
  renderAttachmentArtifact,
} from '../Parts/attachmentHost';
import { setAppPartRenderers } from '../Parts/slots';
import { MessageFiles as Files } from '@librechat/chat/components';

jest.mock('~/Providers', () => ({
  useFileMapContext: () => ({}),
  useShareContext: () => ({}),
}));

jest.mock('~/components/Chat/Messages/Content/Stl/StlAttachmentCard', () => ({
  __esModule: true,
  default: ({ attachment }: { attachment: { filename?: string } }) => (
    <div data-testid="stl-card">{attachment.filename}</div>
  ),
}));

jest.mock('~/hooks', () => ({ useLocalize: () => (key: string) => key }));

setAppPartRenderers({
  renderMarkdown: () => null,
  renderAgentIcon: () => null,
  renderImage: () => null,
  renderFilePreview: () => null,
});

const filesHost: FilesHost = {
  renderEndpointIcon: () => null,
  useDeleteFile: () => () => undefined,
  getPreviewUrl: () => undefined,
  useAttachmentDownload: () => () => undefined,
  useAttachmentPreview: () => ({ status: 'ready' }),
  useKnownFiles: () => [],
  classifyAttachment,
  classifyUpload,
  renderAttachmentArtifact,
};

const message = (files: TMessage['files']): TMessage => ({ messageId: 'm1', files }) as TMessage;

describe('Files renders an uploaded STL as the 3D viewer card', () => {
  it('draws the card for the .stl upload and a chip for the other file', () => {
    render(
      <FilesHostProvider host={filesHost}>
        <Files
          files={message([
            {
              file_id: 'stl-upload',
              filename: 'bracket.stl',
              type: 'application/octet-stream',
              filepath: '/uploads/bracket.stl',
              bytes: 2048,
            },
            {
              file_id: 'txt-upload',
              filename: 'notes.txt',
              type: 'text/plain',
              filepath: '/uploads/notes.txt',
              bytes: 20,
            },
          ]).files}
        />
      </FilesHostProvider>,
    );

    expect(screen.getByTestId('stl-card')).toHaveTextContent('bracket.stl');
    expect(screen.queryByRole('button', { name: 'bracket.stl' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'notes.txt' })).toBeInTheDocument();
  });
});
