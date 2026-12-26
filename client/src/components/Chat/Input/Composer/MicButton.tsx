import React, { memo, useEffect, useRef } from 'react';
import { Mic, MicOff, Square } from 'lucide-react';
import { IconButton } from '@librechat/client';
import { useAudioLevels } from '@librechat/chat/react';
import type { Dictation } from '~/hooks/Input/useDictation';
import { HOLD_MS } from '~/hooks/Input/pushToTalk';
import { useLocalize } from '~/hooks';
import { cn } from '~/utils';

/** A ring behind the button that swells with the voice, so a child sees the mic hears them. */
function LevelRing({ active }: { active: boolean }) {
  const read = useAudioLevels(active);
  const ringRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!active) {
      return;
    }
    let frame = 0;
    const draw = () => {
      const level = read() ?? 0;
      if (ringRef.current != null) {
        ringRef.current.style.transform = `scale(${1 + level * 0.7})`;
        ringRef.current.style.opacity = String(0.25 + level * 0.5);
      }
      frame = window.requestAnimationFrame(draw);
    };
    frame = window.requestAnimationFrame(draw);
    return () => window.cancelAnimationFrame(frame);
  }, [active, read]);

  return (
    <span
      ref={ringRef}
      data-testid="mic-level"
      aria-hidden="true"
      className="bg-surface-destructive pointer-events-none absolute inset-0 rounded-full opacity-25 transition-transform duration-75"
    />
  );
}

interface MicButtonProps {
  dictation: Dictation;
  /** Host speech gate: settings not loaded, composer locked, and so on. */
  disabled: boolean;
}

/**
 * Push-to-talk. A press held past `HOLD_MS` records until release; a shorter
 * press is a tap that starts a take the next press ends. Both ends go through
 * `finish`, which sends or composes per the send-on-release setting.
 */
function MicButton({ dictation, disabled }: MicButtonProps) {
  const localize = useLocalize();
  const { active, transcribing, micError } = dictation;
  const dictating = active || transcribing;
  /* Speech input whose service is not there (a browser without it, an STT endpoint down). */
  const unavailable = dictating ? null : (dictation.unavailable ?? null);
  const isDisabled =
    transcribing || (!dictating && (disabled || dictation.startDisabled || unavailable != null));

  /* Refs, because the pointer handlers run between renders of a take. */
  const activeRef = useRef(active);
  activeRef.current = active;
  const pressRef = useRef<number | null>(null);

  const onPointerDown = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (isDisabled || event.button > 0) {
      return;
    }
    event.preventDefault();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    if (activeRef.current) {
      pressRef.current = null;
      dictation.finish();
      return;
    }
    pressRef.current = Date.now();
    dictation.start();
  };

  const onPointerUp = () => {
    const pressedAt = pressRef.current;
    pressRef.current = null;
    /* A short press, or one released before the mic opened (the permission
       prompt), is a tap: the take runs until the next press. */
    if (pressedAt == null || !activeRef.current || Date.now() - pressedAt < HOLD_MS) {
      return;
    }
    dictation.finish();
  };

  /* The browser took the gesture (a scroll, a call): keep the words, never send them. */
  const onPointerCancel = () => {
    const pressed = pressRef.current != null;
    pressRef.current = null;
    if (pressed && activeRef.current) {
      dictation.stopToComposer();
    }
  };

  /* Pointer presses are handled above; only keyboard activation (detail 0) toggles here. */
  const onClick = (event: React.MouseEvent<HTMLButtonElement>) => {
    if (event.detail !== 0 || isDisabled) {
      return;
    }
    if (activeRef.current) {
      dictation.finish();
    } else {
      dictation.start();
    }
  };

  let label = localize('com_ui_use_micrphone');
  let hint = localize('com_ui_hold_to_talk');
  if (dictating) {
    label = hint = localize('com_ui_stop');
  } else if (micError != null) {
    label = hint = localize('com_ui_mic_unavailable');
  } else if (unavailable != null) {
    label = `${label}: ${unavailable}`;
    hint = unavailable;
  }

  let icon = <Mic className="size-5 pointer-coarse:size-6" aria-hidden="true" />;
  if (dictating) {
    icon = <Square className="size-4 fill-current" aria-hidden="true" />;
  } else if (micError != null) {
    icon = <MicOff className="size-5 pointer-coarse:size-6" aria-hidden="true" />;
  }

  return (
    <IconButton
      label={label}
      title={hint}
      aria-pressed={active}
      data-mic-error={micError ?? undefined}
      size="lg"
      shape="composer"
      variant={active ? 'destructive' : 'ghost'}
      disabled={isDisabled}
      onPointerDown={onPointerDown}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      onContextMenu={(event) => event.preventDefault()}
      onClick={onClick}
      className={cn(
        'relative touch-none select-none [-webkit-touch-callout:none] pointer-coarse:size-14',
      )}
    >
      {active && <LevelRing active={active} />}
      <span
        className={cn(
          'relative flex h-full w-full items-center justify-center',
          !active &&
            micError == null &&
            'text-text-secondary hover:text-text-primary transition-colors',
          !active && micError != null && 'text-text-destructive',
        )}
      >
        {icon}
      </span>
    </IconButton>
  );
}

export default memo(MicButton);
