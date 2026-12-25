/**
 * @jest-environment jsdom
 */
import React from 'react';
import { act, render, screen, fireEvent } from '@testing-library/react';
import type { TAttachment } from 'librechat-data-provider';
import type { ReactElement } from 'react';
import type { FilesHost, AttachmentDownloadTarget } from '../../../react/files';
import type { MessagePartsImageProps } from '../../../react/host';
import { createMessagePartsHost } from '../../../__fixtures__/partsHost';
import { MessagePartsHostProvider } from '../../../react/host';
import Attachment, { AttachmentGroup } from '../Attachment';
import { FilesHostProvider } from '../../../react/files';
import { initEnglish } from '../../../__fixtures__/i18n';
import { HiddenAttachmentsContext } from '../media';

/** jsdom ships an inert observer: the row is on screen or off it as each test says. */
const mockVisibility = { current: true };
jest.mock('../useInView', () => ({
  useInView: () => [{ current: null }, mockVisibility.current],
}));

const TRANSLATIONS: Record<string, string> = {
  com_ui_media_not_shown: 'not shown',
  com_ui_file: 'File',
  com_ui_download: 'Download',
  com_ui_n_files: '{{0}} files',
  com_ui_show_n_files: 'Show {{0}} files',
  com_ui_hide_n_files: 'Hide {{0}} files',
};

jest.mock('@librechat/client', () => ({
  ...jest.requireActual('@librechat/client'),
  useLocalize: () => (key: string, values?: Record<string, string>) =>
    Object.entries(values ?? {}).reduce(
      (text, [name, value]) => text.replace(`{{${name}}}`, value),
      TRANSLATIONS[key] ?? key,
    ),
}));

const baseHost: FilesHost = {
  renderEndpointIcon: () => null,
  useDeleteFile: () => () => undefined,
  getPreviewUrl: () => undefined,
};

function file(overrides: Record<string, unknown> = {}): TAttachment {
  return {
    file_id: 'file-1',
    filename: 'results.zip',
    filepath: '/files/results.zip',
    type: 'execute_code',
    source: 'local',
    user: 'user-1',
    bytes: 2048,
    messageId: 'message-1',
    toolCallId: 'tool-1',
    ...overrides,
  } as TAttachment;
}

function renderRow(
  ui: ReactElement,
  host?: Partial<FilesHost>,
  parts?: Partial<Parameters<typeof createMessagePartsHost>[0]>,
) {
  const tree = (
    <MessagePartsHostProvider host={createMessagePartsHost(parts)}>{ui}</MessagePartsHostProvider>
  );
  if (host == null) {
    return render(tree);
  }
  return render(<FilesHostProvider host={{ ...baseHost, ...host }}>{tree}</FilesHostProvider>);
}

describe('Attachment', () => {
  it('draws a file row that a click leaves alone when no files host is mounted', () => {
    renderRow(<Attachment attachment={file()} />);

    const row = screen.getByRole('button', { name: 'results.zip' });
    fireEvent.click(row);

    expect(row).toBeInTheDocument();
  });

  it('hands the file to the host download hook and calls what it returns', () => {
    const download = jest.fn();
    const targets: AttachmentDownloadTarget[] = [];
    renderRow(<Attachment attachment={file()} />, {
      useAttachmentDownload: (target) => {
        targets.push(target);
        return download;
      },
    });

    fireEvent.click(screen.getByRole('button', { name: 'results.zip' }));

    expect(download).toHaveBeenCalledTimes(1);
    expect(targets[targets.length - 1]).toEqual({
      href: '/files/results.zip',
      filename: 'results.zip',
      fileId: 'file-1',
      user: 'user-1',
      source: 'local',
    });
  });

  it('draws the viewer the host names for a tool artifact', () => {
    renderRow(<Attachment attachment={file({ filename: 'report.html' })} />, {
      classifyAttachment: () => ({ kind: 'panel', artifactType: 'html' }),
      renderAttachmentArtifact: ({ artifact }) => (
        <div data-testid="viewer">{artifact.kind === 'panel' ? artifact.artifactType : ''}</div>
      ),
    });

    expect(screen.getByTestId('viewer')).toHaveTextContent('html');
    expect(screen.queryByRole('button', { name: 'report.html' })).not.toBeInTheDocument();
  });

  it('falls back to the file row when the host names no viewer', () => {
    renderRow(<Attachment attachment={file({ filename: 'report.html' })} />, {
      classifyAttachment: () => null,
    });

    expect(screen.getByRole('button', { name: 'report.html' })).toBeInTheDocument();
  });

  it('shows the download placeholder while the host reports a pending preview', () => {
    const { container } = renderRow(<Attachment attachment={file()} />, {
      useAttachmentPreview: () => ({ status: 'pending' }),
    });

    expect(screen.getByRole('button', { name: 'Download results.zip' })).toBeInTheDocument();
    expect(container.querySelector('[aria-busy="true"]')).not.toBeNull();
  });

  it('draws nothing for a file with no stored path', () => {
    const { container } = renderRow(<Attachment attachment={file({ filepath: '' })} />);

    expect(container).toBeEmptyDOMElement();
  });
});

describe('AttachmentGroup', () => {
  it('collapses several files behind one toggle that names them', () => {
    renderRow(
      <AttachmentGroup
        attachments={[file(), file({ file_id: 'file-2', filename: 'raw-data.zip' })]}
      />,
    );

    const toggle = screen.getByRole('button', { name: 'Show 2 files' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByText(/results\.zip, raw-data\.zip/)).toBeInTheDocument();

    fireEvent.click(toggle);

    expect(screen.getByRole('button', { name: 'Hide 2 files' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
  });

  it('takes the collapsed files out of the tab order and the accessibility tree', () => {
    renderRow(
      <AttachmentGroup
        attachments={[file(), file({ file_id: 'file-2', filename: 'raw-data.zip' })]}
      />,
    );

    const toggle = screen.getByRole('button', { name: 'Show 2 files' });
    const folded = document.getElementById(
      toggle.getAttribute('aria-controls') ?? '',
    )?.firstElementChild;
    expect(folded).toHaveAttribute('aria-hidden', 'true');
    expect(folded).toHaveAttribute('inert');

    fireEvent.click(toggle);

    expect(folded).toHaveAttribute('aria-hidden', 'false');
    expect(folded).not.toHaveAttribute('inert');
  });

  it('draws one file without a toggle', () => {
    renderRow(<AttachmentGroup attachments={[file()]} />);

    expect(screen.queryByRole('button', { name: /files$/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'results.zip' })).toBeInTheDocument();
  });

  it('draws a model file the host names as stl as its viewer, not a file chip', () => {
    renderRow(
      <AttachmentGroup
        attachments={[
          file({ file_id: 'stl-1', filename: 'e2e-cube.stl', filepath: '/files/e2e-cube.stl' }),
          file({ file_id: 'scad-1', filename: 'e2e-cube.scad', filepath: '/files/e2e-cube.scad' }),
        ]}
      />,
      {
        classifyAttachment: (attachment) =>
          attachment.filename?.endsWith('.stl') ? { kind: 'stl' } : null,
        renderAttachmentArtifact: ({ attachment, artifact }) => (
          <div data-testid="viewer">
            {artifact.kind === 'stl' ? `stl:${attachment.filename}` : 'other'}
          </div>
        ),
      },
    );

    expect(screen.getByTestId('viewer')).toHaveTextContent('stl:e2e-cube.stl');
    expect(screen.getByRole('button', { name: 'e2e-cube.scad' })).toBeInTheDocument();
  });
});

describe('media attachments', () => {
  beforeEach(() => {
    mockVisibility.current = true;
  });

  it('asks for nothing until the row is on screen, and keeps the clip’s box meanwhile', () => {
    mockVisibility.current = false;
    const { container } = renderRow(
      <Attachment
        attachment={file({
          filename: 'clip.mp4',
          type: 'video/mp4',
          filepath: '/api/letibot/media/m-1?endpoint=letibot&model=session',
        })}
      />,
    );

    expect(container.querySelector('video')).toBeNull();
    expect(screen.getByTestId('attachment-video')).toBeInTheDocument();
  });

  it('draws a clip as the browser’s player, fed from the path the attachment carries', () => {
    const { container } = renderRow(
      <Attachment
        attachment={file({
          filename: 'clip.mp4',
          type: 'video/mp4',
          filepath: '/api/letibot/media/m-1?endpoint=letibot&model=session',
        })}
      />,
    );

    const player = container.querySelector('video');
    expect(player).not.toBeNull();
    expect(player).toHaveAttribute('controls');
    expect(player).toHaveAttribute('preload', 'metadata');
    expect(player).toHaveAttribute('src', '/api/letibot/media/m-1?endpoint=letibot&model=session');
    expect(screen.getByTestId('attachment-video')).toBeInTheDocument();
  });

  it('plays a clip from the source the host resolves, and keeps its box until that source lands', () => {
    const asked: [string, boolean][] = [];
    const pending = (src: string, enabled: boolean) => {
      asked.push([src, enabled]);
      return { src: '', failed: false };
    };
    const { container, rerender } = renderRow(
      <Attachment
        attachment={file({
          filename: 'clip.mp4',
          type: 'video/mp4',
          filepath: '/api/letibot/media/m-1?endpoint=letibot&model=session',
        })}
      />,
      undefined,
      { useMediaSrc: pending },
    );

    // The bytes are on their way: the player waits in its own box rather than asking for the route.
    expect(container.querySelector('video')).toBeNull();
    expect(screen.getByTestId('attachment-video')).toBeInTheDocument();
    expect(asked[asked.length - 1]).toEqual([
      '/api/letibot/media/m-1?endpoint=letibot&model=session',
      true,
    ]);

    rerender(
      <MessagePartsHostProvider
        host={createMessagePartsHost({
          useMediaSrc: (src) => ({
            src: src.startsWith('/api/letibot/media/') ? 'blob:clip' : src,
            failed: false,
          }),
        })}
      >
        <Attachment
          attachment={file({
            filename: 'clip.mp4',
            type: 'video/mp4',
            filepath: '/api/letibot/media/m-1?endpoint=letibot&model=session',
          })}
        />
      </MessagePartsHostProvider>,
    );

    expect(container.querySelector('video')).toHaveAttribute('src', 'blob:clip');
  });

  it('says in one quiet line that a clip the host could not read was not shown', () => {
    const { container } = renderRow(
      <Attachment
        attachment={file({
          filename: 'gone.mp4',
          type: 'video/mp4',
          filepath: '/api/letibot/media/m-7?endpoint=letibot&model=session',
        })}
      />,
      undefined,
      { useMediaSrc: (src) => ({ src, failed: true }) },
    );

    expect(screen.getByTestId('attachment-failed')).toHaveTextContent('gone.mp4 · not shown');
    expect(container.querySelector('video')).toBeNull();
  });

  it('draws a sound as the browser’s player, and a picture with no pixels as a picture', () => {
    const { container } = renderRow(
      <AttachmentGroup
        attachments={[
          file({
            file_id: 'sound-1',
            filename: 'take.wav',
            type: 'audio/wav',
            filepath: '/api/letibot/media/m-2',
          }),
          file({
            file_id: 'shot-1',
            filename: 'shot.png',
            type: 'image/png',
            filepath: '/api/letibot/media/m-3',
          }),
        ]}
      />,
      undefined,
      { renderImage: () => <div data-testid="host-image" /> },
    );

    expect(container.querySelector('audio')).toHaveAttribute('controls');
    expect(screen.getByTestId('attachment-audio')).toBeInTheDocument();
    expect(screen.getByTestId('host-image')).toBeInTheDocument();
  });

  it('writes the file’s size on its chip beside its kind', () => {
    renderRow(
      <Attachment
        attachment={file({
          filename: 'report.pdf',
          type: 'application/pdf',
          filepath: '/api/letibot/media/m-4',
          bytes: 18432,
        })}
      />,
    );

    expect(screen.getByRole('button', { name: 'report.pdf' })).toHaveTextContent(
      'Document · 18.0 KB',
    );
  });

  it('says in one quiet line that a clip’s bytes could not be read', () => {
    const { container } = renderRow(
      <Attachment
        attachment={file({
          filename: 'gone.mp4',
          type: 'video/mp4',
          filepath: '/api/letibot/media/m-5',
        })}
      />,
    );

    fireEvent.error(container.querySelector('video') as HTMLVideoElement);

    expect(screen.getByTestId('attachment-failed')).toHaveTextContent('gone.mp4 · not shown');
    expect(container.querySelector('video')).toBeNull();
  });

  it('plays a tool’s clip inline, muted and looping, with its name, size and a download', () => {
    const downloads: AttachmentDownloadTarget[] = [];
    const clicked = jest.fn();
    const { container } = renderRow(
      <Attachment
        attachment={file({
          file_id: 'clip-1',
          filename: 'orbit.mp4',
          type: 'video/mp4',
          filepath: '/uploads/user-1/orbit.mp4',
          bytes: 1572864,
        })}
      />,
      {
        useAttachmentDownload: (target) => {
          downloads.push(target);
          return clicked;
        },
      },
    );

    const player = container.querySelector('video') as HTMLVideoElement;
    expect(player).toHaveAttribute('controls');
    expect(player).toHaveAttribute('loop');
    expect(player).toHaveAttribute('playsinline');
    expect(player.muted).toBe(true);
    expect(player).not.toHaveAttribute('poster');
    expect(screen.getByText('· 1.5 MB')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Download orbit.mp4' }));
    expect(clicked).toHaveBeenCalledTimes(1);
    expect(downloads[downloads.length - 1]).toMatchObject({
      href: '/uploads/user-1/orbit.mp4',
      filename: 'orbit.mp4',
      fileId: 'clip-1',
    });
  });

  it('takes the still the same tool call returned as the clip’s poster, and draws it once', () => {
    const { container } = renderRow(
      <AttachmentGroup
        attachments={[
          file({
            file_id: 'still-1',
            filename: 'still.png',
            type: 'image/png',
            filepath: '/images/user-1/still.png',
            toolCallId: 'call-anim',
          }),
          file({
            file_id: 'clip-1',
            filename: 'orbit.mp4',
            type: 'video/mp4',
            filepath: '/uploads/user-1/orbit.mp4',
            toolCallId: 'call-anim',
          }),
          file({
            file_id: 'other-1',
            filename: 'other.png',
            type: 'image/png',
            filepath: '/images/user-1/other.png',
            toolCallId: 'call-other',
          }),
        ]}
      />,
      undefined,
      { renderImage: ({ imagePath }) => <div data-testid="host-image">{imagePath}</div> },
    );

    const player = container.querySelector('video') as HTMLVideoElement;
    expect(player.getAttribute('poster')).toMatch(/\/images\/user-1\/still\.png$/);
    const pictures = screen.getAllByTestId('host-image').map((node) => node.textContent);
    expect(pictures).toEqual(['/images/user-1/other.png']);
  });

  it('leaves the pictures alone when a tool call returned more than one beside its clip', () => {
    const { container } = renderRow(
      <AttachmentGroup
        attachments={[
          file({ file_id: 'a', filename: 'a.png', type: 'image/png', filepath: '/images/a.png' }),
          file({ file_id: 'b', filename: 'b.png', type: 'image/png', filepath: '/images/b.png' }),
          file({
            file_id: 'c',
            filename: 'c.webm',
            type: 'video/webm',
            filepath: '/uploads/c.webm',
          }),
        ]}
      />,
      undefined,
      { renderImage: () => <div data-testid="host-image" /> },
    );

    expect(container.querySelector('video')).not.toHaveAttribute('poster');
    expect(screen.getAllByTestId('host-image')).toHaveLength(2);
  });

  it('keeps the still and the download of a clip the browser cannot play', () => {
    const { container } = renderRow(
      <AttachmentGroup
        attachments={[
          file({
            file_id: 'still-1',
            filename: 'still.png',
            type: 'image/png',
            filepath: '/images/user-1/still.png',
          }),
          file({
            file_id: 'clip-1',
            filename: 'orbit.mp4',
            type: 'video/mp4',
            filepath: '/uploads/user-1/orbit.mp4',
          }),
        ]}
      />,
      {},
    );

    fireEvent.error(container.querySelector('video') as HTMLVideoElement);

    expect(container.querySelector('video')).toBeNull();
    expect(screen.getByTestId('attachment-video-still').getAttribute('src')).toMatch(
      /\/images\/user-1\/still\.png$/,
    );
    expect(screen.getByTestId('attachment-failed')).toHaveTextContent('orbit.mp4 · not shown');
    expect(screen.getByRole('button', { name: 'Download orbit.mp4' })).toBeInTheDocument();
  });

  it('hands a picture to the host renderer with its path and pixels, and takes an error back', () => {
    const calls: MessagePartsImageProps[] = [];
    render(
      <MessagePartsHostProvider
        host={createMessagePartsHost({
          renderImage: (props) => {
            calls.push(props);
            return <div data-testid="host-image" />;
          },
        })}
      >
        <Attachment
          attachment={file({
            file_id: 'shot-1',
            filename: 'shot.png',
            type: 'image/png',
            filepath: '/api/letibot/media/m-6',
            width: 480,
            height: 300,
          })}
        />
      </MessagePartsHostProvider>,
    );

    expect(calls[calls.length - 1]).toMatchObject({
      altText: 'shot.png',
      imagePath: '/api/letibot/media/m-6',
      width: 480,
      height: 300,
    });
    // The bytes failing turns the picture into the quiet line, not a broken frame.
    act(() => calls[calls.length - 1].onError?.());
    expect(screen.getByTestId('attachment-failed')).toHaveTextContent('shot.png · not shown');
    expect(screen.queryByTestId('host-image')).toBeNull();
  });
});
