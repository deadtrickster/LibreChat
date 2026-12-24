import { readRoomDraft, roomDraftKey, writeRoomDraft } from './draft';

afterEach(() => sessionStorage.clear());

describe('room drafts', () => {
  it('gives the words back after a reload, per conversation', () => {
    const dm = roomDraftKey('letibot', 'dm', null, 'sam@box1');
    const host = roomDraftKey('letibot', 'host', null, null);
    writeRoomDraft(dm, 'half a sentence');

    expect(readRoomDraft(dm)).toBe('half a sentence');
    expect(readRoomDraft(host)).toBe('');
    expect(readRoomDraft(roomDraftKey('letibot', 'dm', null, 'alex@box1'))).toBe('');
  });

  it('forgets a draft once it is empty, so a sent line does not return', () => {
    const key = roomDraftKey('letibot', 'host', 12, null);
    writeRoomDraft(key, 'said');
    writeRoomDraft(key, '  ');

    expect(sessionStorage.getItem(key)).toBeNull();
    expect(readRoomDraft(key)).toBe('');
  });
});
