import {
  AttachmentRefError,
  ATTACHMENT_REF_MAX_BYTES,
  attachmentRef,
  collectAttachmentRefs,
  formatImageAttachmentRefs,
  parseAttachmentRef,
  resolveAttachmentRefsInToolArguments,
} from './attachmentRefs';
import type { AttachmentRefFile } from './attachmentRefs';

const OWNER = 'user-alex';
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

const imageFile = (over: Partial<AttachmentRefFile> = {}): AttachmentRefFile => ({
  file_id: 'file-photo',
  user: OWNER,
  type: 'image/png',
  bytes: PNG.length,
  source: 'local',
  filepath: '/app/uploads/user-alex/photo.png',
  filename: 'photo.png',
  ...over,
});

describe('attachment refs', () => {
  it('round-trips the handle the model is shown', () => {
    expect(attachmentRef('file-photo')).toBe('attachment:file-photo');
    expect(parseAttachmentRef('attachment:file-photo')).toBe('file-photo');
    expect(parseAttachmentRef(' attachment:file-photo ')).toBe('file-photo');
    expect(parseAttachmentRef('https://example.test/photo.png')).toBeNull();
    expect(parseAttachmentRef('attachment:')).toBeNull();
    expect(parseAttachmentRef('attachment:two words')).toBeNull();
  });

  it('finds handles only under url-like argument names', () => {
    const refs = collectAttachmentRefs({
      url: attachmentRef('a'),
      data_url: attachmentRef('b'),
      image: attachmentRef('c'),
      nested: { image_url: attachmentRef('d'), note: attachmentRef('e') },
      prompt: attachmentRef('f'),
      list: [{ dataUrl: attachmentRef('a') }],
    });
    expect([...refs].sort()).toEqual(['a', 'b', 'c', 'd']);
  });

  it('resolves a handle to a data URL of the stored bytes', async () => {
    const readFile = jest.fn(async () => PNG);
    const args = await resolveAttachmentRefsInToolArguments(
      { url: attachmentRef('file-photo'), instruction: 'make the fur pink' },
      { userId: OWNER, getFile: async () => imageFile(), readFile },
    );

    expect(args).toEqual({
      url: `data:image/png;base64,${PNG.toString('base64')}`,
      instruction: 'make the fur pink',
    });
    expect(readFile).toHaveBeenCalledWith(expect.objectContaining({ file_id: 'file-photo' }));
  });

  it('resolves every url-like argument, including a nested one', async () => {
    const args = await resolveAttachmentRefsInToolArguments(
      {
        data_url: attachmentRef('file-photo'),
        input: { image: attachmentRef('file-photo') },
      },
      { userId: OWNER, getFile: async () => imageFile(), readFile: async () => PNG },
    );

    const dataUrl = `data:image/png;base64,${PNG.toString('base64')}`;
    expect(args).toEqual({ data_url: dataUrl, input: { image: dataUrl } });
  });

  it('leaves arguments without a handle untouched', async () => {
    const getFile = jest.fn();
    const args = { url: 'https://example.test/cat.png', data_url: 'data:image/png;base64,AA' };
    await expect(
      resolveAttachmentRefsInToolArguments(args, {
        userId: OWNER,
        getFile,
        readFile: async () => PNG,
      }),
    ).resolves.toBe(args);
    expect(getFile).not.toHaveBeenCalled();
  });

  it('refuses a handle with no requesting user', async () => {
    const getFile = jest.fn();
    await expect(
      resolveAttachmentRefsInToolArguments(
        { url: attachmentRef('file-photo') },
        { userId: undefined, getFile, readFile: async () => PNG },
      ),
    ).rejects.toMatchObject({ code: 'not_found' });
    expect(getFile).not.toHaveBeenCalled();
  });

  it("refuses another user's file even when the lookup returns it", async () => {
    await expect(
      resolveAttachmentRefsInToolArguments(
        { url: attachmentRef('file-photo') },
        {
          userId: 'user-sam',
          getFile: async () => imageFile({ user: OWNER }),
          readFile: async () => PNG,
        },
      ),
    ).rejects.toMatchObject({ code: 'not_found', name: 'AttachmentRefError' });
  });

  it('refuses a missing file', async () => {
    await expect(
      resolveAttachmentRefsInToolArguments(
        { url: attachmentRef('file-gone') },
        { userId: OWNER, getFile: async () => null, readFile: async () => PNG },
      ),
    ).rejects.toBeInstanceOf(AttachmentRefError);
  });

  it('refuses a file that is not an image', async () => {
    await expect(
      resolveAttachmentRefsInToolArguments(
        { url: attachmentRef('file-doc') },
        {
          userId: OWNER,
          getFile: async () => imageFile({ file_id: 'file-doc', type: 'application/pdf' }),
          readFile: async () => PNG,
        },
      ),
    ).rejects.toMatchObject({ code: 'not_image' });

    await expect(
      resolveAttachmentRefsInToolArguments(
        { url: attachmentRef('file-none') },
        {
          userId: OWNER,
          getFile: async () => imageFile({ file_id: 'file-none', type: null }),
          readFile: async () => PNG,
        },
      ),
    ).rejects.toMatchObject({ code: 'not_image' });
  });

  it('refuses a file over the byte cap before reading it', async () => {
    const readFile = jest.fn(async () => PNG);
    await expect(
      resolveAttachmentRefsInToolArguments(
        { url: attachmentRef('file-big') },
        {
          userId: OWNER,
          getFile: async () =>
            imageFile({ file_id: 'file-big', bytes: ATTACHMENT_REF_MAX_BYTES + 1 }),
          readFile,
        },
      ),
    ).rejects.toMatchObject({ code: 'too_large' });
    expect(readFile).not.toHaveBeenCalled();
  });

  it('refuses bytes that grow past the cap on read', async () => {
    await expect(
      resolveAttachmentRefsInToolArguments(
        { url: attachmentRef('file-photo') },
        {
          userId: OWNER,
          getFile: async () => imageFile({ bytes: 10 }),
          readFile: async () => Buffer.alloc(ATTACHMENT_REF_MAX_BYTES + 1, 1),
        },
      ),
    ).rejects.toMatchObject({ code: 'too_large' });
  });

  it('refuses a file whose storage object is missing', async () => {
    await expect(
      resolveAttachmentRefsInToolArguments(
        { url: attachmentRef('file-photo') },
        { userId: OWNER, getFile: async () => imageFile(), readFile: async () => null },
      ),
    ).rejects.toMatchObject({ code: 'unreadable' });
  });
});

describe('formatImageAttachmentRefs', () => {
  it('names every attached image with its handle', () => {
    expect(
      formatImageAttachmentRefs([
        { file_id: 'file-photo', filename: 'cat.png', type: 'image/png', source: 'local' },
        { file_id: 'file-scan', type: 'image/jpeg' },
      ]),
    ).toBe(
      [
        'Attached image(s). A tool that takes an image URL accepts a ref below:',
        '- "cat.png": attachment:file-photo',
        '- attachment:file-scan',
      ].join('\n'),
    );
  });

  it('skips files that are not images, have no handle, or stay out of the prompt', () => {
    expect(formatImageAttachmentRefs([])).toBeUndefined();
    expect(
      formatImageAttachmentRefs([
        { file_id: 'file-doc', filename: 'a.pdf', type: 'application/pdf', source: 'local' },
        { file_id: '', filename: 'x.png', type: 'image/png', source: 'local' },
        {
          file_id: 'file-hidden',
          filename: 'y.png',
          type: 'image/png',
          source: 'local',
          llmDeliveryPath: 'none',
        },
      ]),
    ).toBeUndefined();
  });
});
