/**
 * @jest-environment jsdom
 */
import { render, screen } from '@testing-library/react';
import type { TFile } from 'librechat-data-provider';
import type { FilesHost } from '../../../react/files';
import { FilesHostProvider } from '../../../react/files';
import { createMessagePartsHost } from '../../../__fixtures__/partsHost';
import { MessagePartsHostProvider } from '../../../react/host';
import { initEnglish } from '../../../__fixtures__/i18n';
import MessageFiles from '../Files';

beforeAll(initEnglish);

const stl: TFile = {
  user: 'owner',
  bytes: 2048,
  embedded: false,
  object: 'file',
  usage: 0,
  file_id: 'stl-upload',
  filename: 'bracket.stl',
  type: 'application/octet-stream',
  filepath: '/uploads/bracket.stl',
};

const notes: TFile = {
  ...stl,
  file_id: 'notes-upload',
  filename: 'notes.txt',
  type: 'text/plain',
  filepath: '/uploads/notes.txt',
};

const filesHost = (
  renderAttachmentArtifact: FilesHost['renderAttachmentArtifact'],
  classifyUpload: FilesHost['classifyUpload'] = (file) =>
    file?.filename?.endsWith('.stl') ? { kind: 'stl' } : null,
): FilesHost => ({
  renderEndpointIcon: () => null,
  useDeleteFile: () => () => undefined,
  getPreviewUrl: () => undefined,
  classifyAttachment: () => null,
  classifyUpload,
  renderAttachmentArtifact,
});

function renderFiles(files: TFile[], host: FilesHost) {
  return render(
    <MessagePartsHostProvider host={createMessagePartsHost()}>
      <FilesHostProvider host={host}>
        <MessageFiles files={files} />
      </FilesHostProvider>
    </MessagePartsHostProvider>,
  );
}

describe('MessageFiles with an STL upload', () => {
  it('hands the model to the host 3D viewer instead of a file chip', () => {
    const renderAttachmentArtifact = jest.fn(() => <div data-testid="stl-card" />);
    renderFiles([stl], filesHost(renderAttachmentArtifact));

    expect(screen.getByTestId('stl-card')).toBeInTheDocument();
    expect(renderAttachmentArtifact).toHaveBeenCalledWith(
      expect.objectContaining({ attachment: stl, artifact: { kind: 'stl' } }),
    );
    expect(screen.queryByRole('button', { name: stl.filename })).not.toBeInTheDocument();
  });

  it('leaves an ordinary upload a file chip', () => {
    const renderAttachmentArtifact = jest.fn(() => <div data-testid="stl-card" />);
    renderFiles([notes], filesHost(renderAttachmentArtifact));

    expect(renderAttachmentArtifact).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: notes.filename })).toBeInTheDocument();
  });

  it('keeps both in one message, the chip first and the model as a card', () => {
    const renderAttachmentArtifact = jest.fn(() => <div data-testid="stl-card" />);
    renderFiles([stl, notes], filesHost(renderAttachmentArtifact));

    expect(screen.getByTestId('stl-card')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: notes.filename })).toBeInTheDocument();
    expect(renderAttachmentArtifact).toHaveBeenCalledTimes(1);
  });
});
