import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { LetibotMediaContract, LetibotMediaItem } from 'librechat-data-provider';
import { LetibotMediaError } from '~/data-provider/Letibot/media';

/**
 * The media card: each kind draws what the brief asks of it, nothing is asked for before the row is
 * on screen, and a refusal is one quiet line. The media query and the in-view hook are driven from
 * here; the STL card is a stub, since its own suites cover the viewer.
 */

const mockCalls: [string, string, string, boolean][] = [];
const mockAnswers: Record<
  string,
  {
    data?: { blob: Blob; contentType: string };
    error?: { code: string; message: string };
    loading?: boolean;
  }
> = {};
const mockRefetch = jest.fn();

jest.mock('~/data-provider/Letibot/media', () => ({
  ...jest.requireActual('~/data-provider/Letibot/media'),
  useLetibotMediaQuery: (endpoint: string, model: string, mediaId: string, enabled: boolean) => {
    mockCalls.push([endpoint, model, mediaId, enabled]);
    const answer = mockAnswers[mediaId] ?? {};
    return {
      data: answer.data,
      error: answer.error,
      // react-query v4's shape: a disabled query is `isLoading` with no data and nothing in flight.
      isLoading: answer.data === undefined && answer.error === undefined,
      isFetching: answer.loading === true,
      isError: answer.error !== undefined,
      refetch: mockRefetch,
    };
  },
}));

let mockInView = false;
jest.mock('~/components/Chat/Messages/Content/Stl/useInView', () => ({
  useInView: () => [jest.requireActual('react').useRef(null), mockInView],
}));

jest.mock('~/components/Chat/Messages/Content/Stl/StlAttachmentCard', () => ({
  __esModule: true,
  default: (props: { attachment: { filename?: string; file_id?: string }; bytes?: unknown }) => (
    <div
      data-testid="stl-card"
      data-file={props.attachment.filename}
      data-file-id={props.attachment.file_id}
      data-has-bytes={props.bytes ? 'true' : 'false'}
    />
  ),
}));

jest.mock('@librechat/chat/components', () => ({
  DialogImage: ({
    isOpen,
    items,
    index,
  }: {
    isOpen: boolean;
    items?: { src: string; alt?: string }[];
    index?: number;
  }) =>
    isOpen ? (
      <div data-testid="dialog-image" data-count={items?.length ?? 0} data-index={index ?? -1}>
        {items?.[index ?? 0]?.src}
      </div>
    ) : null,
}));

const mockTriggerDownload = jest.fn();
jest.mock('~/utils', () => ({
  ...jest.requireActual('~/utils'),
  triggerDownload: (...args: unknown[]) => mockTriggerDownload(...args),
}));

import MediaCard from '../MediaCard';

const ENDPOINT = 'letibot';
const MODEL = 'media@staging';

const item = (over: Partial<LetibotMediaItem> & { id: string }): LetibotMediaItem => ({
  kind: 'image',
  mime: 'image/png',
  name: 'shot.png',
  bytes: 18412,
  width: 1024,
  height: 768,
  ...over,
});

const fence = (items: LetibotMediaItem[], call_id = 'call_read_1'): LetibotMediaContract => ({
  version: 1,
  call_id,
  items,
});

const blob = (text: string, type = 'image/png') => new Blob([text], { type }) as unknown as Blob;

let urlCounter = 0;
const createdUrls: string[] = [];

beforeEach(() => {
  mockCalls.length = 0;
  for (const key of Object.keys(mockAnswers)) {
    delete mockAnswers[key];
  }
  mockRefetch.mockReset();
  mockTriggerDownload.mockReset();
  mockInView = false;
  urlCounter = 0;
  createdUrls.length = 0;
  URL.createObjectURL = jest.fn((b: Blob) => {
    const url = `blob:mock/${++urlCounter}/${b.size}`;
    createdUrls.push(url);
    return url;
  });
  URL.revokeObjectURL = jest.fn();
});

const card = (media: LetibotMediaContract) => (
  <MediaCard media={media} endpoint={ENDPOINT} model={MODEL} />
);

describe('the media card', () => {
  test('a picture keeps its shape before the bytes arrive and fetches nothing off screen', () => {
    mockAnswers.m_pic = {};
    render(card(fence([item({ id: 'm_pic' })])));
    const row = screen.getByTestId('letibot-media');
    expect(row).toHaveAttribute('data-call-id', 'call_read_1');
    expect(row).toHaveAttribute('data-in-view', 'false');
    const button = screen.getByTestId('letibot-media-image');
    expect(button).toHaveAttribute('data-status', 'idle');
    expect(button).toHaveAttribute('aria-disabled', 'true');
    // The width and height the fence named are on the img: the box is reserved before any byte.
    const img = within(button).getByRole('img');
    expect(img).toHaveAttribute('width', '1024');
    expect(img).toHaveAttribute('height', '768');
    expect(img).not.toHaveAttribute('src');
    expect(mockCalls).toEqual([[ENDPOINT, MODEL, 'm_pic', false]]);
  });

  test('a picture with no shape keeps a square, and one that failed to decode says so', () => {
    mockAnswers.m_plain = { data: { blob: blob('x'), contentType: 'image/png' } };
    mockInView = true;
    render(card(fence([item({ id: 'm_plain', width: null, height: null })])));
    const button = screen.getByTestId('letibot-media-image');
    expect(button).toHaveClass('w-40');
    const img = within(button).getByRole('img', { name: 'shot.png' });
    expect(img).toHaveAttribute('src', createdUrls[0]);
    fireEvent.error(img);
    expect(screen.getByTestId('letibot-media-error')).toHaveAttribute('data-code', 'undecodable');
  });

  test('once on screen the picture loads, and a click opens the gallery over the row pictures', async () => {
    mockAnswers.m_a = { data: { blob: blob('a'), contentType: 'image/png' } };
    mockAnswers.m_b = { data: { blob: blob('bb'), contentType: 'image/png' } };
    mockInView = true;
    render(
      card(
        fence([item({ id: 'm_a', name: 'first.png' }), item({ id: 'm_b', name: 'second.png' })]),
      ),
    );
    const thumbs = screen.getAllByTestId('letibot-media-image');
    expect(thumbs.map((t) => t.getAttribute('data-status'))).toEqual(['ready', 'ready']);
    expect(screen.queryByTestId('dialog-image')).toBeNull();
    await userEvent.click(thumbs[1]);
    const dialog = screen.getByTestId('dialog-image');
    expect(dialog).toHaveAttribute('data-count', '2');
    expect(dialog).toHaveAttribute('data-index', '1');
    expect(dialog).toHaveTextContent(createdUrls[1]);
    // Every ask was enabled, and each picture was asked for by its own id.
    expect(mockCalls.every(([, , , enabled]) => enabled)).toBe(true);
    expect([...new Set(mockCalls.map(([, , id]) => id))].sort()).toEqual(['m_a', 'm_b']);
  });

  test('a refusal is one quiet line with the code, never an image', () => {
    mockAnswers.m_gone = { error: { code: 'no_media', message: 'session holds no media m_gone' } };
    mockInView = true;
    render(card(fence([item({ id: 'm_gone' })])));
    const line = screen.getByTestId('letibot-media-error');
    expect(line).toHaveAttribute('data-code', 'no_media');
    expect(line).toHaveTextContent('shot.png');
    expect(line).toHaveTextContent('not shown');
    expect(line).toHaveTextContent('no longer available');
    expect(line).not.toHaveTextContent('session holds no media');
    expect(screen.queryByRole('img')).toBeNull();
    expect(screen.queryByTestId('letibot-media-image')).toBeNull();
  });

  test('a video is the browser own player, in a fixed box that waits for the bytes', () => {
    mockInView = true;
    const clip = item({
      id: 'm_clip',
      kind: 'video',
      mime: 'video/mp4',
      name: 'clip.mp4',
      bytes: 29,
      width: null,
      height: null,
    });
    mockAnswers.m_clip = { loading: true };
    const { rerender } = render(card(fence([clip])));
    const box = screen.getByTestId('letibot-media-video');
    expect(box).toHaveClass('aspect-video');
    expect(box).toHaveAttribute('data-status', 'loading');
    expect(screen.queryByRole('video')).toBeNull();
    mockAnswers.m_clip = { data: { blob: blob('clip', 'video/mp4'), contentType: 'video/mp4' } };
    rerender(card(fence([clip])));
    const video = screen.getByTestId('letibot-media-video');
    expect(video).toHaveAttribute('data-status', 'ready');
    const player = video.querySelector('video');
    expect(player).not.toBeNull();
    expect(player).toHaveAttribute('controls');
    expect(player).toHaveAttribute('src', createdUrls[0]);
    expect(player).toHaveAttribute('playsinline');
  });

  test('a file is a named row with its size in words, fetched only when asked to download', async () => {
    const pdf = item({
      id: 'm_pdf',
      kind: 'file',
      mime: 'application/pdf',
      name: 'report.pdf',
      bytes: 18432,
      width: null,
      height: null,
    });
    mockAnswers.m_pdf = {
      data: { blob: blob('%PDF', 'application/pdf'), contentType: 'application/pdf' },
    };
    mockRefetch.mockResolvedValue({ isError: false, data: mockAnswers.m_pdf.data });
    render(card(fence([pdf])));
    const row = screen.getByTestId('letibot-media-file');
    expect(within(row).getByText('report.pdf')).toBeInTheDocument();
    expect(screen.getByTestId('letibot-media-size')).toHaveTextContent('18 KiB');
    expect(mockCalls).toEqual([[ENDPOINT, MODEL, 'm_pdf', false]]);
    const download = within(row).getByRole('button', { name: 'Download report.pdf' });
    await userEvent.click(download);
    await waitFor(() => expect(mockTriggerDownload).toHaveBeenCalledTimes(1));
    expect(mockRefetch).toHaveBeenCalled();
    expect(mockTriggerDownload).toHaveBeenCalledWith(createdUrls[0], 'report.pdf');
  });

  test('a file whose size was not measured says so, and a refused download says why', async () => {
    const notes = item({
      id: 'm_out',
      kind: 'file',
      mime: 'text/plain',
      name: 'notes.txt',
      bytes: null,
      width: null,
      height: null,
    });
    mockAnswers.m_out = {
      error: { code: 'outside_workspace', message: 'a path that must not be echoed' },
    };
    mockRefetch.mockResolvedValue({
      isError: true,
      error: new LetibotMediaError(403, 'outside_workspace', 'a path'),
    });
    render(card(fence([notes])));
    expect(screen.getByTestId('letibot-media-size')).toHaveTextContent('size unknown');
    await userEvent.click(screen.getByRole('button', { name: 'Download notes.txt' }));
    const line = await screen.findByTestId('letibot-media-error');
    expect(line).toHaveAttribute('data-code', 'outside_workspace');
    expect(line).toHaveTextContent("outside the session's workspace");
    expect(mockTriggerDownload).not.toHaveBeenCalled();
  });

  test('an STL goes to the 3D viewer card with the bytes it read; a model it cannot draw is a file row', async () => {
    mockInView = true;
    mockAnswers.m_stl = {
      data: { blob: blob('solid tetra', 'model/stl'), contentType: 'model/stl' },
    };
    mockAnswers.m_3mf = { data: { blob: blob('zip', 'model/3mf'), contentType: 'model/3mf' } };
    render(
      card(
        fence([
          item({
            id: 'm_stl',
            kind: 'model',
            mime: 'model/stl',
            name: 'cube.stl',
            bytes: 128,
            width: null,
            height: null,
          }),
          item({
            id: 'm_3mf',
            kind: 'model',
            mime: 'model/3mf',
            name: 'part.3mf',
            bytes: 2048,
            width: null,
            height: null,
          }),
        ]),
      ),
    );
    const stage = screen.getByTestId('stl-card');
    expect(stage).toHaveAttribute('data-file', 'cube.stl');
    expect(stage).toHaveAttribute('data-file-id', 'letibot-media:m_stl');
    expect(stage).toHaveAttribute('data-has-bytes', 'true');
    const three = screen.getByTestId('letibot-media-file');
    expect(three).toHaveAttribute('data-kind', 'model');
    expect(within(three).getByText('part.3mf')).toBeInTheDocument();
    expect(within(three).getByTestId('letibot-media-size')).toHaveTextContent('2 KiB');
  });
});
