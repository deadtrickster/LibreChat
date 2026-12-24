/**
 * A rooms composer's unsent words, kept in this tab's session storage so a reload under the
 * composer gives them back. One key per conversation: the room, its thread and the dm's seat.
 */
const PREFIX = 'lc.letibot.roomDraft:';

export function roomDraftKey(
  endpoint: string,
  room: string,
  thread: number | null | undefined,
  to: string | null | undefined,
): string {
  return `${PREFIX}${endpoint}\u0000${room}\u0000${thread ?? ''}\u0000${to ?? ''}`;
}

export function readRoomDraft(key: string, store: Storage | undefined = safeStore()): string {
  try {
    return store?.getItem(key) ?? '';
  } catch {
    return '';
  }
}

/** An empty draft is no draft: its key goes, so a sent line does not come back. */
export function writeRoomDraft(
  key: string,
  text: string,
  store: Storage | undefined = safeStore(),
): void {
  try {
    if (text.trim() === '') {
      store?.removeItem(key);
    } else {
      store?.setItem(key, text);
    }
  } catch {
    /* storage full or refused: the draft lives only as long as the page */
  }
}

function safeStore(): Storage | undefined {
  try {
    return typeof sessionStorage === 'undefined' ? undefined : sessionStorage;
  } catch {
    return undefined;
  }
}
