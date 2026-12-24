import { X } from 'lucide-react';
import { useState } from 'react';
import {
  Button,
  Dropdown,
  Input,
  OGDialog,
  OGDialogContent,
  OGDialogHeader,
  OGDialogTitle,
} from '@librechat/client';
import type { Reminder } from '~/data-provider/Assistant';
import {
  useCreateReminderMutation,
  useReminderActionMutation,
  useRemindersQuery,
} from '~/data-provider/Assistant';
import { LIVE, RINGING } from './reminderFormat';
import useAssistantChat from './useAssistantChat';
import { useLocalize } from '~/hooks';

const REPEATS: Record<string, string | null> = {
  none: null,
  daily: 'FREQ=DAILY',
  weekdays: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR',
  weekly: 'WEEKLY',
};

function ReminderRow({
  reminder,
  asGuardian = false,
}: {
  reminder: Reminder;
  asGuardian?: boolean;
}) {
  const localize = useLocalize();
  const action = useReminderActionMutation();
  const ringing = RINGING.has(reminder.state) || reminder.state === 'snoozed';
  const mayCancel =
    LIVE.has(reminder.state) &&
    (asGuardian || reminder.owner === reminder.createdBy || reminder.policy.ownerMayCancel);
  return (
    <li
      className="border-border-light flex flex-wrap items-center gap-x-3 gap-y-1 border-b py-2 last:border-b-0"
      data-testid="assistant-reminder-row"
      data-state={reminder.state}
    >
      <div className="min-w-0 flex-1 basis-48">
        <div className="text-text-primary truncate text-sm">{reminder.text}</div>
        <div className="text-text-secondary truncate text-xs">
          {reminder.words}
          {reminder.state !== 'scheduled' &&
            ` · ${localize(`com_assistant_state_${reminder.state}` as 'com_assistant_state_missed')}`}
        </div>
      </div>
      <div className="flex max-w-full shrink-0 flex-wrap gap-1.5">
        {ringing && (
          <>
            <Button
              size="sm"
              className="max-md:min-h-10"
              variant="outline"
              disabled={action.isLoading}
              onClick={() => action.mutate({ id: reminder.id, action: 'snooze' })}
            >
              {localize('com_assistant_snooze')}
            </Button>
            <Button
              size="sm"
              className="max-md:min-h-10"
              variant="outline"
              disabled={action.isLoading}
              onClick={() => action.mutate({ id: reminder.id, action: 'done' })}
            >
              {localize('com_assistant_done')}
            </Button>
          </>
        )}
        {mayCancel && (
          <Button
            size="sm"
            className="max-md:min-h-10"
            variant="outline"
            disabled={action.isLoading}
            onClick={() => action.mutate({ id: reminder.id, action: 'cancel' })}
          >
            {localize('com_ui_cancel')}
          </Button>
        )}
      </div>
    </li>
  );
}

/** A reminder by hand: what, when, how often; for a guarded kid when `forUserId` is set. */
function NewReminder({ forUserId, testId }: { forUserId?: string; testId: string }) {
  const localize = useLocalize();
  const create = useCreateReminderMutation();
  const [text, setText] = useState('');
  const [when, setWhen] = useState('');
  const [repeat, setRepeat] = useState('none');
  const [error, setError] = useState<string | null>(null);
  const submit = () => {
    if (!text.trim() || !when) {
      return;
    }
    setError(null);
    const rule = REPEATS[repeat];
    let body;
    if (rule === 'WEEKLY') {
      const day = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'][new Date(when).getDay()];
      body = { rrule: `FREQ=WEEKLY;BYDAY=${day}`, dtstart: when };
    } else {
      body = rule ? { rrule: rule, dtstart: when } : { at: when };
    }
    create.mutate(
      { text: text.trim(), ...body, ...(forUserId && { forUserId }) },
      {
        onSuccess: () => {
          setText('');
          setWhen('');
          setRepeat('none');
        },
        onError: (e: unknown) =>
          setError(
            (e as { response?: { data?: { error?: string } } })?.response?.data?.error ??
              localize('com_assistant_reminder_failed'),
          ),
      },
    );
  };
  return (
    <form
      className="flex flex-wrap items-end gap-2"
      data-testid={testId}
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <label className="flex min-w-0 flex-1 basis-40 flex-col gap-1 text-xs">
        <span className="text-text-secondary">{localize('com_assistant_reminder_what')}</span>
        <Input
          value={text}
          onChange={(e) => setText(e.target.value)}
          maxLength={300}
          data-testid={`${testId}-text`}
        />
      </label>
      <label className="flex min-w-0 flex-1 basis-44 flex-col gap-1 text-xs">
        <span className="text-text-secondary">{localize('com_assistant_reminder_when')}</span>
        <Input
          className="w-full min-w-0"
          type="datetime-local"
          value={when}
          onChange={(e) => setWhen(e.target.value)}
          data-testid={`${testId}-when`}
        />
      </label>
      <div className="flex flex-col gap-1 text-xs">
        <span className="text-text-secondary" id={`${testId}-repeat-label`}>
          {localize('com_assistant_reminder_repeat')}
        </span>
        <Dropdown
          value={repeat}
          onChange={(v) => setRepeat(v as string)}
          options={[
            { value: 'none', label: localize('com_assistant_repeat_none') },
            { value: 'daily', label: localize('com_assistant_repeat_daily') },
            { value: 'weekdays', label: localize('com_assistant_repeat_weekdays') },
            { value: 'weekly', label: localize('com_assistant_repeat_weekly') },
          ]}
          sizeClasses="w-[150px]"
          triggerClassName="max-md:min-h-10"
          aria-labelledby={`${testId}-repeat-label`}
          testId={`${testId}-repeat`}
        />
      </div>
      <Button
        type="submit"
        size="sm"
        className="max-md:min-h-10"
        disabled={create.isLoading || !text.trim() || !when}
        data-testid={`${testId}-save`}
      >
        {localize('com_assistant_reminder_add')}
      </Button>
      {error && <p className="text-text-destructive w-full text-xs">{error}</p>}
    </form>
  );
}

function KidReminders({ kidId, name }: { kidId: string; name: string }) {
  const localize = useLocalize();
  const { data } = useRemindersQuery(kidId);
  const rows = data?.reminders ?? [];
  return (
    <section className="flex flex-col gap-2" data-testid="assistant-kid-reminders">
      <h3 className="text-text-primary text-sm font-medium">
        {localize('com_assistant_reminders_for', { 0: name })}
      </h3>
      {rows.length > 0 ? (
        <ul>
          {rows.map((r) => (
            <ReminderRow key={r.id} reminder={r} asGuardian />
          ))}
        </ul>
      ) : (
        <p className="text-text-secondary text-xs">{localize('com_assistant_reminders_none')}</p>
      )}
      <NewReminder forUserId={kidId} testId={`assistant-new-reminder-${kidId}`} />
    </section>
  );
}

export default function RemindersDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const localize = useLocalize();
  const { me } = useAssistantChat();
  const { data } = useRemindersQuery(undefined, open);
  const mine = data?.reminders ?? [];
  const upcoming = mine.filter((r) => r.state !== 'missed');
  const missed = mine.filter((r) => r.state === 'missed');
  /* A guarded kid's reminders show in that kid's own section below. */
  const kidIds = new Set(me?.family.kids.map((k) => k.userId) ?? []);
  const forOthers = (data?.setForOthers ?? []).filter((r) => !kidIds.has(r.owner));
  return (
    <OGDialog open={open} onOpenChange={onOpenChange}>
      <OGDialogContent
        showCloseButton={false}
        className="max-h-[90dvh] w-11/12 max-w-2xl overflow-y-auto"
        data-testid="assistant-reminders-dialog"
      >
        <OGDialogHeader className="flex min-w-0 flex-row items-center justify-between gap-2 text-start">
          <OGDialogTitle>{localize('com_assistant_reminders')}</OGDialogTitle>
          <button
            type="button"
            onClick={() => onOpenChange(false)}
            className="text-text-secondary hover:bg-surface-hover focus-visible:ring-text-primary inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg focus-visible:ring-2 focus-visible:outline-hidden"
            aria-label={localize('com_ui_close')}
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </OGDialogHeader>
        <div className="flex min-w-0 flex-col gap-5">
          <section className="flex flex-col gap-2">
            {upcoming.length > 0 ? (
              <ul>
                {upcoming.map((r) => (
                  <ReminderRow key={r.id} reminder={r} />
                ))}
              </ul>
            ) : (
              <p className="text-text-secondary text-xs">
                {localize('com_assistant_reminders_none')}
              </p>
            )}
            <NewReminder testId="assistant-new-reminder" />
          </section>
          {missed.length > 0 && (
            <section className="flex flex-col gap-2">
              <h3 className="text-text-primary text-sm font-medium">
                {localize('com_assistant_missed_heading')}
              </h3>
              <ul>
                {missed.map((r) => (
                  <ReminderRow key={r.id} reminder={r} />
                ))}
              </ul>
            </section>
          )}
          {forOthers.length > 0 && (
            <section className="flex flex-col gap-2">
              <h3 className="text-text-primary text-sm font-medium">
                {localize('com_assistant_set_for_others')}
              </h3>
              <ul>
                {forOthers.map((r) => (
                  <ReminderRow key={r.id} reminder={r} asGuardian />
                ))}
              </ul>
            </section>
          )}
          {me?.family.kids.map((kid) => (
            <KidReminders key={kid.userId} kidId={kid.userId} name={kid.name} />
          ))}
        </div>
      </OGDialogContent>
    </OGDialog>
  );
}
