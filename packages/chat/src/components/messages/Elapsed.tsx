import { memo, useContext, useEffect, useState } from 'react';
import { useAtomValue } from 'jotai';
import { Button, Shimmer, useLocalize, useLanguage } from '@librechat/client';
import type { NamedExoticComponent } from 'react';
import { submissionStartFamily } from '../../react/generation';
import { ChatContext } from '../../react/chat/context';
import { getElapsedDurationLabels } from './duration';

/** What the streaming reply holds so far: whether any of it arrived, and a size that grows as it
 *  does. `busy` is a tool call still running, which is quiet without being stuck. */
export type StreamProgress = { hasContent: boolean; size: number; busy: boolean };

/** Past this the reader is told the model is still being waited on. */
export const WAITING_AFTER_S = 5;
/** Past this with nothing at all, the wait reads as a model that may be down. */
export const NOT_STARTED_AFTER_S = 45;
/** Past this with no new word mid-answer, the reply reads as stalled. */
export const STALLED_AFTER_S = 30;

export type StreamState = 'waiting' | 'not_started' | 'stalled' | undefined;

/** The one line the elapsed slot adds, from the seconds since the start and since the last word. */
export function streamState(
  progress: StreamProgress | undefined,
  sinceStart: number,
  sinceProgress: number,
): StreamState {
  if (progress == null || progress.busy) {
    return undefined;
  }
  if (!progress.hasContent) {
    if (sinceStart >= NOT_STARTED_AFTER_S) {
      return 'not_started';
    }
    return sinceStart >= WAITING_AFTER_S ? 'waiting' : undefined;
  }
  return sinceProgress >= STALLED_AFTER_S ? 'stalled' : undefined;
}

const elapsedSeconds = (start: number): number =>
  Math.max(0, Math.floor((Date.now() - start) / 1000));

type ElapsedVisibility = {
  isSubmitting: boolean;
  isLatestMessage: boolean;
  isCreatedByUser?: boolean;
  siblingIdx?: number;
  siblingCount?: number;
};

/**
 * Whether the elapsed indicator belongs under a row: the latest assistant row
 * while its generation streams — but only at the newest sibling position.
 * `latestMessageId` follows the SELECTED branch, so during a regeneration a
 * settled older sibling the reader paged to mid-stream would otherwise satisfy
 * the same latest+submitting gate the withheld hover actions use, and a
 * counting timer under settled content misleads in a way hidden buttons don't.
 */
export const shouldShowElapsed = ({
  isSubmitting,
  isLatestMessage,
  isCreatedByUser,
  siblingIdx,
  siblingCount,
}: ElapsedVisibility): boolean =>
  isSubmitting &&
  isLatestMessage &&
  isCreatedByUser !== true &&
  (siblingIdx ?? 0) === (siblingCount ?? 1) - 1;

/**
 * Elapsed generation time under the actively streaming response, in the footer
 * slot the hover actions occupy once the answer lands. The once-per-second tick
 * is component-local state, so parents that re-render per streaming token never
 * re-render on its account. The compact reading is hidden from assistive
 * technology in favor of a spoken equivalent; neither is an `aria-live` region,
 * so the tick never announces.
 *
 * The reading carries the same shimmer a running tool call's label carries. It
 * only ever renders mid-generation (see `shouldShowElapsed`), so there is no
 * settled state for the animation to misrepresent.
 */
const Elapsed: NamedExoticComponent<{ index: number; progress?: StreamProgress }> = memo(
  function Elapsed({ index, progress }: { index: number; progress?: StreamProgress }) {
    const submissionStart = useAtomValue(submissionStartFamily(index));
    return <ElapsedTimer start={submissionStart ?? undefined} progress={progress} />;
  },
);

/** Opens the chat's model picker, the way its keyboard shortcut does. */
function openModelPicker() {
  document.querySelector<HTMLElement>('[data-testid="model-selector-button"]')?.click();
}

/**
 * A slow, silent or stalled stream says so in words, with the two ways out: stop it, or pick
 * another model. Without this a dead provider and a slow one look the same.
 */
function StreamHint({ state, quietSeconds }: { state: StreamState; quietSeconds: number }) {
  const localize = useLocalize();
  const language = useLanguage();
  const chat = useContext(ChatContext);
  if (state == null) {
    return null;
  }
  if (state === 'waiting') {
    return (
      <span className="text-text-secondary text-sm" data-testid="stream-hint">
        {localize('com_ui_stream_waiting')}
      </span>
    );
  }
  const quiet = getElapsedDurationLabels(quietSeconds * 1000, language);
  const text =
    state === 'not_started'
      ? localize('com_ui_stream_not_started')
      : localize('com_ui_stream_stalled', { 0: localize(quiet.key, quiet.values) });
  return (
    <span
      role="status"
      data-testid="stream-hint"
      data-state={state}
      className="text-text-secondary flex flex-wrap items-center gap-2 text-sm"
    >
      <span>{text}</span>
      {chat != null && (
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="rounded-md max-md:min-h-10"
          onClick={() => void chat.stopGenerating()}
        >
          {localize('com_ui_stop')}
        </Button>
      )}
      <Button
        type="button"
        size="sm"
        variant="outline"
        className="rounded-md max-md:min-h-10"
        onClick={openModelPicker}
      >
        {localize('com_ui_pick_another_model')}
      </Button>
    </span>
  );
}

/** The bare ticker behind `Elapsed`, for surfaces whose start time does not
 *  come from the chat submission store (e.g. subagent turns started by their
 *  trigger). Falls back to mount time when no start is known. */
export const ElapsedTimer: NamedExoticComponent<{ start?: number; progress?: StreamProgress }> =
  memo(function ElapsedTimer({
    start: startAt,
    progress,
  }: {
    start?: number;
    progress?: StreamProgress;
  }) {
    const localize = useLocalize();
    const language = useLanguage();
    const [mountTime] = useState(() => Date.now());
    const start = startAt ?? mountTime;
    const [seconds, setSeconds] = useState(() => elapsedSeconds(start));
    /** When the reply last grew; a run of tokens moves it, a silence leaves it behind. */
    const [progressAt, setProgressAt] = useState(() => Date.now());
    const size = progress?.size;
    useEffect(() => {
      setProgressAt(Date.now());
    }, [size]);

    useEffect(() => {
      setSeconds(elapsedSeconds(start));
      const intervalId = setInterval(() => setSeconds(elapsedSeconds(start)), 1000);
      return () => clearInterval(intervalId);
    }, [start]);
    const quietSeconds = elapsedSeconds(progressAt);
    const state = streamState(progress, seconds, quietSeconds);

    const labels = getElapsedDurationLabels(seconds * 1000, language);
    /** `ps-1.5` puts the reading on the column everything else in this slot
     *  shares: the streaming dot pads the same 6px to center on the size-6
     *  header icon's axis (see `EmptyTextPart`), and the hover-button glyphs
     *  that replace the timer sit behind the same `p-1.5`. Inline-start, so
     *  the alignment holds in RTL. */
    return (
      <span className="text-text-secondary flex flex-wrap items-center gap-x-3 gap-y-1 ps-1.5">
        <Shimmer aria-hidden="true" className="tabular-nums" data-testid="stream-elapsed">
          {localize(labels.key, labels.values)}
        </Shimmer>
        <span className="sr-only">{localize(labels.announcedKey, labels.announcedValues)}</span>
        <StreamHint state={state} quietSeconds={quietSeconds} />
      </span>
    );
  });

export default Elapsed;
