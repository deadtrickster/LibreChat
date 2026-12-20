import { ContentTypes } from 'librechat-data-provider';
import type { TMessage } from 'librechat-data-provider';
import { collectGalleryMedia } from '../mediaGallery';

const message = (fields: Record<string, unknown>): TMessage => fields as unknown as TMessage;

describe('collectGalleryMedia', () => {
  it('collects images from several messages in message order', () => {
    const messages = [
      message({
        messageId: 'u1',
        isCreatedByUser: true,
        files: [
          {
            file_id: 'f1',
            filename: 'first.png',
            type: 'image/png',
            filepath: '/images/u/first.png',
          },
          {
            file_id: 'f2',
            filename: 'second.jpg',
            type: 'image/jpeg',
            filepath: '/images/u/second.jpg',
          },
        ],
      }),
      message({
        messageId: 'a1',
        content: [{ type: ContentTypes.TOOL_CALL, tool_call: { id: 'tc1', name: 'imagegen' } }],
        attachments: [
          {
            file_id: 'f3',
            filename: 'generated.webp',
            filepath: '/images/a/generated.webp',
            toolCallId: 'tc1',
          },
        ],
      }),
      message({
        messageId: 'u2',
        isCreatedByUser: true,
        content: [
          {
            type: ContentTypes.IMAGE_FILE,
            image_file: {
              file_id: 'f4',
              filename: 'upload.png',
              filepath: '/images/u/upload.png',
            },
          },
        ],
      }),
    ];

    expect(collectGalleryMedia(messages).map((item) => item.src)).toEqual([
      '/images/u/first.png',
      '/images/u/second.jpg',
      '/images/a/generated.webp',
      '/images/u/upload.png',
    ]);
  });

  it('orders tool-call images by their content part, not by the attachment array', () => {
    const messages = [
      message({
        messageId: 'a1',
        content: [
          { type: ContentTypes.TOOL_CALL, tool_call: { id: 'tc1', name: 'imagegen' } },
          { type: ContentTypes.TOOL_CALL, tool_call: { id: 'tc2', name: 'imagegen' } },
        ],
        attachments: [
          { file_id: 'x', filename: 'two.png', filepath: '/images/two.png', toolCallId: 'tc2' },
          { file_id: 'y', filename: 'one.png', filepath: '/images/one.png', toolCallId: 'tc1' },
        ],
      }),
    ];

    expect(collectGalleryMedia(messages).map((item) => item.src)).toEqual([
      '/images/one.png',
      '/images/two.png',
    ]);
  });

  it('accepts image_url parts as a string or an object url', () => {
    const messages = [
      message({
        messageId: 'a1',
        content: [
          { type: ContentTypes.IMAGE_URL, image_url: 'https://example.com/a.png' },
          { type: ContentTypes.IMAGE_URL, image_url: { url: 'https://example.com/b.png' } },
        ],
      }),
    ];

    expect(collectGalleryMedia(messages).map((item) => item.src)).toEqual([
      'https://example.com/a.png',
      'https://example.com/b.png',
    ]);
  });

  it('skips non-image files and text-routed images', () => {
    const messages = [
      message({
        messageId: 'u1',
        files: [
          {
            file_id: 'p',
            filename: 'doc.pdf',
            type: 'application/pdf',
            filepath: '/images/doc.pdf',
          },
          {
            file_id: 't',
            filename: 'ocr.png',
            type: 'image/png',
            llmDeliveryPath: 'text',
            filepath: '/images/ocr.png',
          },
          { file_id: 'i', filename: 'real.png', type: 'image/png', filepath: '/images/real.png' },
        ],
        attachments: [{ file_id: 'n', filename: 'notes.txt', filepath: '/images/notes.txt' }],
      }),
    ];

    expect(collectGalleryMedia(messages).map((item) => item.src)).toEqual(['/images/real.png']);
  });

  it('resolves stored paths and prefers the local preview', () => {
    const messages = [
      message({
        messageId: 'u1',
        files: [
          {
            file_id: 'f1',
            filename: 'a.png',
            type: 'image/png',
            preview: 'blob:a',
            filepath: '/images/a.png',
          },
          { file_id: 'f2', filename: 'b.png', type: 'image/png', filepath: '/images/b.png' },
        ],
        content: [
          {
            type: ContentTypes.IMAGE_FILE,
            image_file: { file_id: 'f3', filename: 'c.png', filepath: '/images/c.png' },
          },
        ],
      }),
    ];

    expect(
      collectGalleryMedia(messages, {
        resolve: (path) => (path.startsWith('/') ? `https://chat${path}` : path),
        previewFor: (fileId) => (fileId === 'f3' ? 'blob:c' : undefined),
      }).map((item) => item.src),
    ).toEqual(['blob:a', 'https://chat/images/b.png', 'blob:c']);
  });

  it('dedupes a source rendered twice and names each item from its file', () => {
    const messages = [
      message({
        messageId: 'u1',
        files: [{ file_id: 'f1', filename: 'a.png', type: 'image/png', filepath: '/images/a.png' }],
        attachments: [
          { file_id: 'f1', filename: 'a.png', filepath: '/images/a.png', toolCallId: 't' },
        ],
      }),
    ];

    expect(collectGalleryMedia(messages)).toEqual([{ src: '/images/a.png', alt: 'a.png' }]);
  });
});
