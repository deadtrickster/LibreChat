/**
 * One media fence item as the native attachment both kinds of chat draw: the route the bytes come
 * from, and the fields the attachment renderer reads to pick a picture, a clip or a file chip.
 */
import { letibotMediaAttachment, letibotMediaPath } from './letibotMedia';
import type { LetibotMediaItem } from './letibot';

const IMAGE: LetibotMediaItem = {
  id: 'm-3f1a2b4c5d6e7f8091a2b3c4',
  kind: 'image',
  mime: 'image/png',
  name: 'shot.png',
  bytes: 332,
  width: 480,
  height: 300,
};

describe('letibotMediaPath', () => {
  it('names the fork media route with the session the item is read from', () => {
    expect(letibotMediaPath('letibot', 'e2e-session@staging', 'm-1')).toBe(
      '/api/letibot/media/m-1?endpoint=letibot&model=e2e-session%40staging',
    );
  });

  it('escapes both halves of the query so a session name cannot add one', () => {
    expect(letibotMediaPath('leti bot', 'a&model=b', 'm-1')).toBe(
      '/api/letibot/media/m-1?endpoint=leti%20bot&model=a%26model%3Db',
    );
  });
});

describe('letibotMediaAttachment', () => {
  it('carries the route as its path and the call that made it', () => {
    expect(
      letibotMediaAttachment(IMAGE, {
        callId: 'call_read_pic',
        endpoint: 'letibot',
        model: 'e2e-session@staging',
        messageId: 'msg-1',
        userId: 'user-0001',
      }),
    ).toEqual(
      expect.objectContaining({
        file_id: IMAGE.id,
        filename: 'shot.png',
        filepath: letibotMediaPath('letibot', 'e2e-session@staging', IMAGE.id),
        type: 'image/png',
        bytes: 332,
        width: 480,
        height: 300,
        toolCallId: 'call_read_pic',
        messageId: 'msg-1',
        user: 'user-0001',
      }),
    );
  });

  it('leaves a picture’s pixels off a model or a clip, and a name it has not got as its id', () => {
    const model: LetibotMediaItem = {
      id: 'm-2',
      kind: 'model',
      mime: 'model/stl',
      name: '',
      bytes: null,
      width: null,
      height: null,
    };
    const attachment = letibotMediaAttachment(model, {
      callId: '',
      endpoint: 'letibot',
      model: 'session',
    });
    expect(attachment).not.toHaveProperty('width');
    expect(attachment).not.toHaveProperty('height');
    expect(attachment).toMatchObject({
      file_id: 'm-2',
      filename: 'm-2',
      type: 'model/stl',
      bytes: 0,
      toolCallId: '',
      messageId: '',
      user: '',
    });
  });
});
