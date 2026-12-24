import { cn, disabledFillClasses, disabledInkClasses } from '@librechat/client';
import { useId } from 'react';
import { useLocalize } from '~/hooks';
import type { TranslationKeys } from '~/hooks';
import type { SignalKind, SignalMode, SignalPrefs } from '~/data-provider/Letibot/attention';
import {
  SIGNAL_KINDS,
  SIGNAL_MODES,
  useLetibotSignalPrefsQuery,
  useSendLetibotDigestMutation,
  useSetLetibotSignalPrefsMutation,
} from '~/data-provider/Letibot/attention';
import useLetibotEndpoint from '~/hooks/Letibot/useLetibotEndpoint';

const KIND_KEYS: Record<SignalKind, TranslationKeys> = {
  card: 'com_nav_letibot_signal_card',
  ask: 'com_nav_letibot_signal_ask',
  done: 'com_nav_letibot_signal_done',
  failed: 'com_nav_letibot_signal_failed',
  notice: 'com_nav_letibot_signal_notice',
  mention: 'com_nav_letibot_signal_mention',
  reminder: 'com_nav_letibot_signal_reminder',
};

const MODE_KEYS: Record<SignalMode, TranslationKeys> = {
  realtime: 'com_nav_letibot_signal_realtime',
  digest: 'com_nav_letibot_signal_digest',
  off: 'com_nav_letibot_signal_off',
};

const SELECT =
  'border-border-medium bg-surface-primary text-text-primary min-h-10 rounded-md border px-2 text-sm';
/** A select draws its own arrow at the right: room for it, so the word is never under it. */
const KIND_SELECT = cn(SELECT, 'min-w-28 pr-8');

/** An on/off switch a thumb can hit: a phone's tap target, with its state in words as well. */
function Toggle({
  on,
  onChange,
  disabled,
  labelledBy,
  testId,
}: {
  on: boolean;
  onChange: (on: boolean) => void;
  disabled: boolean;
  labelledBy: string;
  testId: string;
}) {
  const localize = useLocalize();
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-labelledby={labelledBy}
      data-testid={testId}
      disabled={disabled}
      onClick={() => onChange(!on)}
      className={cn(
        'focus-visible:ring-text-primary inline-flex min-h-10 min-w-14 items-center justify-center rounded-full border px-3 text-xs font-medium outline-hidden focus-visible:ring-2 disabled:opacity-50',
        on
          ? 'bg-surface-submit border-transparent text-white'
          : 'border-border-medium text-text-secondary',
        disabledFillClasses,
      )}
    >
      {localize(on ? 'com_nav_letibot_on' : 'com_nav_letibot_off')}
    </button>
  );
}

/** The reader's own zone, sent with every change so "07:30" is their morning. */
function localZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

/**
 * Settings > Notifications, for a letibot owner: per kind of signal, push it now, keep it for the
 * morning digest, or drop it; quiet hours that turn "now" into the digest; and when the digest comes.
 */
export default function LetibotSignalSchedules() {
  const localize = useLocalize();
  const endpoint = useLetibotEndpoint();
  const { data: prefs } = useLetibotSignalPrefsQuery(endpoint);
  const save = useSetLetibotSignalPrefsMutation(endpoint);
  const sendNow = useSendLetibotDigestMutation(endpoint);
  const ids = useId();
  if (endpoint === '' || prefs == null) {
    return null;
  }
  const update = (patch: Partial<SignalPrefs>) => save.mutate({ ...patch, tz: localZone() });

  return (
    <div data-testid="letibot-signal-schedules" className="flex flex-col gap-3">
      <div>
        <div className="text-text-primary text-sm font-medium">
          {localize('com_nav_letibot_signals')}
        </div>
        <div className="text-text-secondary mt-1 text-xs">
          {localize('com_nav_letibot_signals_description', { tz: localZone() })}
        </div>
      </div>

      {SIGNAL_KINDS.map((kind) => (
        <div key={kind} className="flex flex-wrap items-center justify-between gap-2">
          <label htmlFor={`${ids}-${kind}`} className="text-text-primary text-sm">
            {localize(KIND_KEYS[kind])}
          </label>
          <select
            id={`${ids}-${kind}`}
            data-testid={`letibot-signal-${kind}`}
            className={KIND_SELECT}
            value={prefs.kinds[kind]}
            disabled={save.isLoading}
            onChange={(e) =>
              update({ kinds: { ...prefs.kinds, [kind]: e.target.value as SignalMode } })
            }
          >
            {SIGNAL_MODES.map((mode) => (
              <option key={mode} value={mode}>
                {localize(MODE_KEYS[mode])}
              </option>
            ))}
          </select>
        </div>
      ))}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div id={`${ids}-quiet`} className="text-text-primary text-sm">
          {localize('com_nav_letibot_quiet_hours')}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="time"
            aria-label={localize('com_nav_letibot_quiet_start')}
            data-testid="letibot-quiet-start"
            className={SELECT}
            value={prefs.quiet.start}
            disabled={!prefs.quiet.on || save.isLoading}
            onChange={(e) => update({ quiet: { ...prefs.quiet, start: e.target.value } })}
          />
          <span className="text-text-secondary text-xs">-</span>
          <input
            type="time"
            aria-label={localize('com_nav_letibot_quiet_end')}
            data-testid="letibot-quiet-end"
            className={SELECT}
            value={prefs.quiet.end}
            disabled={!prefs.quiet.on || save.isLoading}
            onChange={(e) => update({ quiet: { ...prefs.quiet, end: e.target.value } })}
          />
          <Toggle
            testId="letibot-quiet-on"
            on={prefs.quiet.on}
            disabled={save.isLoading}
            onChange={(on) => update({ quiet: { ...prefs.quiet, on } })}
            labelledBy={`${ids}-quiet`}
          />
        </div>
      </div>
      <div className="text-text-secondary -mt-2 text-xs">
        {localize('com_nav_letibot_quiet_hours_description')}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div id={`${ids}-digest`} className="text-text-primary text-sm">
          {localize('com_nav_letibot_digest')}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="time"
            aria-label={localize('com_nav_letibot_digest_at')}
            data-testid="letibot-digest-at"
            className={SELECT}
            value={prefs.digest.at}
            disabled={!prefs.digest.on || save.isLoading}
            onChange={(e) => update({ digest: { ...prefs.digest, at: e.target.value } })}
          />
          <Toggle
            testId="letibot-digest-on"
            on={prefs.digest.on}
            disabled={save.isLoading}
            onChange={(on) => update({ digest: { ...prefs.digest, on } })}
            labelledBy={`${ids}-digest`}
          />
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          data-testid="letibot-digest-now"
          disabled={sendNow.isLoading}
          onClick={() => sendNow.mutate()}
          className={cn(
            'border-border-medium text-text-primary hover:bg-surface-hover focus-visible:ring-text-primary inline-flex min-h-10 items-center justify-center rounded-md border px-3 text-sm font-medium outline-hidden focus-visible:ring-2 disabled:opacity-50',
            disabledInkClasses,
          )}
        >
          {localize('com_nav_letibot_digest_now')}
        </button>
        {sendNow.isSuccess && (
          <span data-testid="letibot-digest-sent" className="text-text-secondary text-xs">
            {localize('com_nav_letibot_digest_sent')}
          </span>
        )}
      </div>
    </div>
  );
}
