/**
 * The rooms data layer on its own: the URLs the chat calls, the byte cap in the room's own words,
 * and what a refusal looks like when the route answered it and when the network did not.
 */
import {
  MAX_ROOM_TEXT_BYTES,
  letibotRoomMessagesUrl,
  letibotRoomPostUrl,
  letibotRoomEventsUrl,
  letibotRoomsUrl,
  roomRefusal,
  roomTextBytes,
  roomTextRefusal,
  roomTooLongMessage,
} from '../rooms';

describe('the URLs', () => {
  test('the room list carries the endpoint and nothing else', () => {
    expect(letibotRoomsUrl('letibot')).toContain('/api/letibot/rooms?endpoint=letibot');
  });

  test('a project room id is percent-encoded in the path, since it holds a slash itself', () => {
    expect(letibotRoomMessagesUrl('letibot', 'project/a156c9c34c8e', { last: 50 })).toContain(
      '/api/letibot/rooms/project%2Fa156c9c34c8e/messages?endpoint=letibot&last=50',
    );
    expect(letibotRoomPostUrl('project/a156c9c34c8e')).toContain(
      '/api/letibot/rooms/project%2Fa156c9c34c8e/messages',
    );
  });

  test('the window is the query it names, and a null thread is no query at all', () => {
    expect(letibotRoomMessagesUrl('letibot', 'host', { last: 20, thread: 9 })).toContain(
      'last=20&thread=9',
    );
    expect(letibotRoomMessagesUrl('letibot', 'host', { since: 410 })).toContain('since=410');
    const url = letibotRoomMessagesUrl('letibot', 'host', { last: 50, thread: null });
    expect(url).not.toContain('thread');
    expect(url).not.toContain('since');
  });

  test('the live stream URL carries no token: the token rides in the header', () => {
    const url = letibotRoomEventsUrl('letibot');
    expect(url).toContain('/api/letibot/rooms/events?endpoint=letibot');
    expect(url).not.toMatch(/token|key|secret/i);
  });
});

describe("the room's cap on one line", () => {
  test('bytes, not characters: an emoji is four of them', () => {
    expect(roomTextBytes('a')).toBe(1);
    expect(roomTextBytes('é')).toBe(2);
    expect(roomTextBytes('🙂')).toBe(4);
    expect(roomTextBytes('🙂'.repeat(MAX_ROOM_TEXT_BYTES / 4))).toBe(MAX_ROOM_TEXT_BYTES);
  });

  test('a line up to the cap is not refused, one byte over is', () => {
    expect(roomTextRefusal('x'.repeat(MAX_ROOM_TEXT_BYTES))).toBeNull();
    expect(roomTextRefusal('x'.repeat(MAX_ROOM_TEXT_BYTES + 1))).toBe(
      roomTooLongMessage(MAX_ROOM_TEXT_BYTES + 1),
    );
  });

  test('the refusal is the room’s own sentence, with the real count in it', () => {
    expect(roomTooLongMessage(4001)).toBe(
      'a message is at most 4000 bytes and this is 4001 - say it shorter, or file the long part as a row and send its id',
    );
  });
});

describe('a refusal', () => {
  test('the code and sentence the route answered with', () => {
    const refusal = roomRefusal({
      response: { data: { error: { code: 'room_unreachable', message: 'no room coordinator' } } },
    });
    expect(refusal).toEqual({ code: 'room_unreachable', message: 'no room coordinator' });
  });

  test('a route that answered with a bare sentence still has one', () => {
    expect(roomRefusal({ response: { data: { error: 'the room is gone' } } })).toEqual({
      code: '',
      message: 'the room is gone',
    });
  });

  test('a call that never got an answer has nothing to show but its own failure', () => {
    expect(roomRefusal(new Error('Network Error'))).toEqual({ code: '', message: '' });
    expect(roomRefusal(undefined)).toEqual({ code: '', message: '' });
  });
});
