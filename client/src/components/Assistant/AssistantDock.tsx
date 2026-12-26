import { useEffect, useState } from 'react';
import { AlarmClock, Bell, BellOff, Eye, ListChecks, Timer } from 'lucide-react';
import type { Reminder } from '~/data-provider/Assistant';
import { useReminderActionMutation, useRemindersQuery } from '~/data-provider/Assistant';
import { chipsOf, countdown, dueAt } from './reminderFormat';
import useAssistantChat from './useAssistantChat';
import RemindersDialog from './RemindersDialog';
import { useLocalize } from '~/hooks';
import { cn } from '~/utils';

/* More than this many ringing at once go behind one chip, so the transcript stays in view. */
const MAX_RINGING = 2;

const chip =
  'inline-flex max-w-[18rem] shrink-0 items-center gap-1 rounded-full max-md:min-h-10 border border-border-light bg-surface-secondary px-2.5 py-1 text-xs text-text-primary';

function useNow(active: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) {
      return;
    }
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

function RingingChip({ reminder }: { reminder: Reminder }) {
  const localize = useLocalize();
  const action = useReminderActionMutation();
  return (
    <span className={cn(chip, 'border-status-warning-border')} data-testid="assistant-chip-ringing">
      <Bell className="text-status-warning h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span className="min-w-0 truncate">{reminder.text}</span>
      <button
        type="button"
        className="text-text-secondary hover:text-text-primary inline-flex shrink-0 items-center underline max-md:min-h-10 max-md:px-1.5"
        disabled={action.isLoading}
        onClick={() => action.mutate({ id: reminder.id, action: 'snooze' })}
      >
        {localize('com_assistant_snooze')}
      </button>
      <button
        type="button"
        className="text-text-secondary hover:text-text-primary inline-flex shrink-0 items-center underline max-md:min-h-10 max-md:px-1.5"
        disabled={action.isLoading}
        onClick={() => action.mutate({ id: reminder.id, action: 'done' })}
      >
        {localize('com_assistant_done')}
      </button>
    </span>
  );
}

/** Above the composer of the Assistant chat: what rings, timers, the next reminder, misses. */
export default function AssistantDock({ conversationId }: { conversationId?: string | null }) {
  const localize = useLocalize();
  const { me, isAssistantChat } = useAssistantChat(conversationId);
  const { data } = useRemindersQuery(undefined, isAssistantChat);
  const [open, setOpen] = useState(false);
  const { ringing, timers, next, missed } = chipsOf(data?.reminders ?? []);
  const now = useNow(isAssistantChat && timers.length > 0);
  if (!isAssistantChat || !me) {
    return null;
  }
  const kidNotice = me.family.role === 'kid' && me.family.supervised === true;
  return (
    <div className="flex flex-col gap-1.5 px-1 pb-1.5" data-testid="assistant-dock">
      {kidNotice && (
        <p
          className="text-text-secondary flex items-start gap-1.5 text-xs"
          data-testid="assistant-kid-notice"
        >
          <Eye className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>{localize('com_assistant_kid_notice')}</span>
        </p>
      )}
      {/* What rings now wraps, so its buttons are never scrolled half out of reach. */}
      {ringing.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5" data-testid="assistant-ringing">
          {ringing.slice(0, MAX_RINGING).map((r) => (
            <RingingChip key={r.id} reminder={r} />
          ))}
          {ringing.length > MAX_RINGING && (
            <button
              type="button"
              className={cn(chip, 'border-status-warning-border hover:bg-surface-hover')}
              data-testid="assistant-chip-more-ringing"
              onClick={() => setOpen(true)}
            >
              <Bell className="text-status-warning h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              {localize('com_assistant_more_ringing', { 0: ringing.length - MAX_RINGING })}
            </button>
          )}
        </div>
      )}
      <div className="flex items-center gap-1.5">
        <div
          className="hide-scrollbar flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto"
          data-testid="assistant-chips"
        >
          {timers.slice(0, 3).map((r) => (
            <span key={r.id} className={chip} data-testid="assistant-chip-timer">
              <Timer className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span className="min-w-0 truncate">{r.text}</span>
              <span className="text-text-secondary shrink-0 tabular-nums">
                {countdown(dueAt(r), now)}
              </span>
            </span>
          ))}
          {next && (
            <span className={chip} data-testid="assistant-chip-next">
              <AlarmClock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span className="min-w-0 truncate">{next.text}</span>
              {next.words && (
                <span className="text-text-secondary min-w-0 truncate">{next.words}</span>
              )}
            </span>
          )}
        </div>
        {/* The buttons stay outside the scrolling row, always whole. */}
        {missed.length > 0 && (
          <button
            type="button"
            className={cn(chip, 'border-border-destructive')}
            data-testid="assistant-chip-missed"
            onClick={() => setOpen(true)}
          >
            <BellOff className="text-status-error h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            {localize('com_assistant_missed', { 0: missed.length })}
          </button>
        )}
        <button
          type="button"
          className={cn(chip, 'hover:bg-surface-hover')}
          data-testid="assistant-reminders-open"
          onClick={() => setOpen(true)}
        >
          <ListChecks className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          {localize('com_assistant_reminders')}
        </button>
      </div>
      <RemindersDialog open={open} onOpenChange={setOpen} />
    </div>
  );
}
