/**
 * Background runs over a reply's parts: the api hands every note over as a NOTICE part, so the
 * fold that once ran over fences runs over the parts as they are drawn.
 */
import { ContentTypes } from 'librechat-data-provider';
import { isTranscriptNote } from '@librechat/chat/components';
import type { NoticePayload, TMessageContentParts } from 'librechat-data-provider';
import type { LetibotAnnouncement } from '~/data-provider/Letibot/banners';
import { repeatsAnnouncement } from '~/components/Letibot/bannerModel';
import { backgroundRuns, textKind } from './background';
import type { BackgroundItem, BackgroundKind } from './background';

function textOf(part: TMessageContentParts): string {
  if (part.type !== ContentTypes.TEXT) {
    return '';
  }
  return typeof part.text === 'string' ? part.text : (part.text?.value ?? '');
}

/** A harness note at info level. A prompt another head sent is the person's, never background. */
function backgroundNote(part: TMessageContentParts): NoticePayload | null {
  if (part.type !== ContentTypes.NOTICE) {
    return null;
  }
  const notice = part[ContentTypes.NOTICE];
  if (!notice?.text || notice.level !== 'info' || notice.kind === 'prompt') {
    return null;
  }
  return isTranscriptNote(notice.kind) ? notice : null;
}

/** A notice drawn as one of the TUI's note lines (a prompt included). */
export function isNoteLine(part: TMessageContentParts | null | undefined): boolean {
  if (part?.type !== ContentTypes.NOTICE) {
    return false;
  }
  const notice = part[ContentTypes.NOTICE];
  return notice?.level === 'info' && isTranscriptNote(notice.kind);
}

export function partBackgroundKind(part: TMessageContentParts | undefined): BackgroundKind {
  if (part == null) {
    return 'other';
  }
  if (part.type === ContentTypes.TEXT) {
    return textKind(textOf(part));
  }
  return backgroundNote(part) ? 'note' : 'other';
}

/** The runs to fold, keyed by first index, over parts that are null where a group stands. */
export function backgroundPartRuns(
  parts: readonly (TMessageContentParts | null | undefined)[],
  wakeTurn = false,
): Map<number, number> {
  const kinds = parts.map((part) => (part == null ? 'other' : partBackgroundKind(part)));
  return new Map(backgroundRuns(kinds, wakeTurn).map((run) => [run.start, run.end]));
}

export function backgroundItems(
  parts: readonly (TMessageContentParts | null | undefined)[],
): BackgroundItem<NoticePayload>[] {
  return parts.flatMap((part): BackgroundItem<NoticePayload>[] => {
    if (part == null) {
      return [];
    }
    const note = backgroundNote(part);
    if (note) {
      return [{ type: 'note', note }];
    }
    const text = textOf(part).trim();
    return part.type === ContentTypes.TEXT && text !== '' ? [{ type: 'reply', text }] : [];
  });
}

/** What a folded run follows, for its top gap: prose, a note line or a folded run, or else. */
export function runFollows(
  previous: TMessageContentParts | null | undefined,
  afterNote: boolean,
): 'prose' | 'note' | undefined {
  if (previous?.type === ContentTypes.TEXT) {
    return 'prose';
  }
  return afterNote ? 'note' : undefined;
}

/** A room line relaying a pinned announcement: the banner at the top is its one copy. */
export function relaysAnnouncement(
  part: TMessageContentParts | null | undefined,
  announced: readonly LetibotAnnouncement[],
): boolean {
  if (part?.type !== ContentTypes.NOTICE) {
    return false;
  }
  const notice = part[ContentTypes.NOTICE];
  return notice?.kind === 'room' && repeatsAnnouncement(notice.text, announced);
}
