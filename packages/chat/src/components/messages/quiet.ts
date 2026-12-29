import { ContentTypes } from 'librechat-data-provider';
import type { TMessage, TMessageContentParts } from 'librechat-data-provider';
import { isTranscriptNote } from '../parts/Notice';

type Kind = 'notice' | 'note' | 'text' | 'blank' | 'other';

function kindOf(part: TMessageContentParts | null | undefined): Kind {
  if (part == null) {
    return 'blank';
  }
  if (part.type === ContentTypes.TEXT) {
    const text = typeof part.text === 'string' ? part.text : (part.text?.value ?? '');
    return text.trim() === '' ? 'blank' : 'text';
  }
  if (part.type === ContentTypes.NOTICE) {
    const notice = part[ContentTypes.NOTICE];
    const note =
      notice?.level === 'info' && notice.kind !== 'prompt' && isTranscriptNote(notice.kind);
    return note ? 'note' : 'notice';
  }
  return 'other';
}

/**
 * A turn with nothing to copy, fork or rate: notices alone, or a wake turn the chat folds whole
 * into one background line (its notes and the model's short answers to them).
 */
export function isQuietTurn(message: TMessage | null | undefined): boolean {
  if (message == null || message.isCreatedByUser === true) {
    return false;
  }
  const kinds = (message.content ?? []).map(kindOf).filter((kind) => kind !== 'blank');
  if (kinds.length === 0) {
    return false;
  }
  if (kinds.every((kind) => kind === 'notice' || kind === 'note')) {
    return true;
  }
  const wake = message.metadata?.letibotWake === true;
  return (
    wake &&
    kinds.length >= 2 &&
    kinds.includes('note') &&
    kinds.every((kind) => kind === 'note' || kind === 'text')
  );
}

/**
 * A wake turn right after a reply by the same session continues it, as the TUI draws a run of
 * deliveries: one author header over the run.
 */
export function continuesAuthor(
  previous: TMessage | null | undefined,
  message: TMessage | null | undefined,
): boolean {
  if (previous == null || message == null) {
    return false;
  }
  return (
    message.metadata?.letibotWake === true &&
    previous.isCreatedByUser !== true &&
    message.isCreatedByUser !== true &&
    previous.sender != null &&
    previous.sender === message.sender &&
    (previous.endpoint ?? '') === (message.endpoint ?? '')
  );
}

/**
 * A reply and the wake turns that continue it, drawn as the one message they were before each wake
 * was stored on its own: the anchor carries the run's parts in order, the rows it took draw nothing.
 * The messages themselves stay apart; only what is drawn changes.
 */
export function foldWakeRuns<T extends { message: TMessage }>(
  rows: readonly T[],
  editingId?: string | number | null,
): (T | null)[] {
  const out: (T | null)[] = [...rows];
  let i = 0;
  while (i < rows.length) {
    const anchor = rows[i];
    let end = i + 1;
    while (
      end < rows.length &&
      continuesAuthor(rows[end - 1].message, rows[end].message) &&
      Array.isArray(rows[end].message.content)
    ) {
      end += 1;
    }
    const content = anchor.message.content;
    if (end > i + 1 && Array.isArray(content) && anchor.message.messageId !== editingId) {
      out[i] = {
        ...anchor,
        message: {
          ...anchor.message,
          content: rows.slice(i, end).flatMap((row) => row.message.content ?? []),
        },
      };
      for (let k = i + 1; k < end; k += 1) {
        out[k] = null;
      }
    }
    i = end;
  }
  return out;
}
