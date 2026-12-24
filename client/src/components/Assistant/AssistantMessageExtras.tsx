import { useState } from 'react';
import { Bell, Briefcase, Keyboard, Mic, PanelTop, Terminal } from 'lucide-react';
import { Button } from '@librechat/client';
import type { TMessage } from 'librechat-data-provider';
import { useCreateReminderMutation, useReminderActionMutation } from '~/data-provider/Assistant';
import { useLocalize } from '~/hooks';
import { contextWords } from './contextWords';

type AssistantMeta = {
  via?: string;
  context?: { id: string; label: string | null; mode: 'new' | 'continue'; singleShot?: boolean };
  tier?: number;
  reminder?: { id: string; occurrence: number; kind: string; text: string; from: string | null };
  handoff?: { id: string; title: string; state: string; queuedAhead?: number };
  cards?: Array<{
    type: string;
    forUserId?: string;
    forName?: string;
    proposal?: {
      text?: string;
      in_minutes?: number;
      at?: string;
      rrule?: string;
      dtstart?: string;
      kind?: string;
    };
  }>;
};

const VIA_ICON: Record<string, typeof Mic> = {
  talk: Mic,
  chat: Keyboard,
  quick: PanelTop,
  tui: Terminal,
};
const card =
  'mt-2 flex flex-wrap items-center gap-2 rounded-xl border border-border-light bg-surface-secondary px-3 py-2 text-sm';

function ReminderCard({ reminder }: { reminder: NonNullable<AssistantMeta['reminder']> }) {
  const localize = useLocalize();
  const action = useReminderActionMutation();
  const [result, setResult] = useState<string | null>(null);
  const act = (kind: 'snooze' | 'done') =>
    action.mutate(
      { id: reminder.id, action: kind },
      {
        onSuccess: () =>
          setResult(
            localize(kind === 'snooze' ? 'com_assistant_snoozed' : 'com_assistant_finished'),
          ),
        onError: (e: unknown) =>
          setResult(
            (e as { response?: { data?: { error?: string } } })?.response?.data?.error ??
              localize('com_assistant_reminder_failed'),
          ),
      },
    );
  return (
    <div className={card} data-testid="assistant-reminder-card">
      <Bell className="text-status-warning h-4 w-4 shrink-0" aria-hidden="true" />
      <span className="min-w-0 flex-1 basis-40">
        {reminder.text}
        {reminder.from && (
          <span className="text-text-secondary">
            {' '}
            · {localize('com_assistant_from', { 0: reminder.from })}
          </span>
        )}
      </span>
      {result ? (
        <span className="text-text-secondary text-xs" data-testid="assistant-reminder-result">
          {result}
        </span>
      ) : (
        <span className="flex shrink-0 gap-1.5">
          <Button
            size="sm"
            className="max-md:min-h-10"
            variant="outline"
            disabled={action.isLoading}
            onClick={() => act('snooze')}
            data-testid="assistant-reminder-snooze"
          >
            {localize('com_assistant_snooze')}
          </Button>
          <Button
            size="sm"
            className="max-md:min-h-10"
            variant="outline"
            disabled={action.isLoading}
            onClick={() => act('done')}
            data-testid="assistant-reminder-done"
          >
            {localize('com_assistant_done')}
          </Button>
        </span>
      )}
    </div>
  );
}

function ForOtherCard({ c }: { c: NonNullable<AssistantMeta['cards']>[number] }) {
  const localize = useLocalize();
  const create = useCreateReminderMutation();
  const p = c.proposal ?? {};
  const confirm = () =>
    create.mutate({
      text: p.text ?? '',
      forUserId: c.forUserId,
      ...(p.in_minutes != null && { inMinutes: p.in_minutes }),
      ...(p.at && { at: p.at }),
      ...(p.rrule && { rrule: p.rrule, dtstart: p.dtstart }),
    });
  return (
    <div className={card} data-testid="assistant-card-for-other">
      <Bell className="h-4 w-4 shrink-0" aria-hidden="true" />
      <span className="min-w-0 flex-1 basis-40">
        {localize('com_assistant_reminder_for', { 0: c.forName ?? '', 1: p.text ?? '' })}
      </span>
      {create.isSuccess ? (
        <span className="text-text-secondary text-xs">
          {localize('com_assistant_reminder_set')}
        </span>
      ) : (
        <Button
          size="sm"
          className="max-md:min-h-10"
          disabled={create.isLoading}
          onClick={confirm}
          data-testid="assistant-card-confirm"
        >
          {localize('com_assistant_confirm')}
        </Button>
      )}
    </div>
  );
}

/** What the Assistant chat adds to a message: how it came, a reminder that rang, queued work. */
export default function AssistantMessageExtras({ message }: { message: TMessage }) {
  const localize = useLocalize();
  const meta = (message.metadata as { assistant?: AssistantMeta } | undefined)?.assistant;
  if (!meta) {
    return null;
  }
  const Via = meta.via ? VIA_ICON[meta.via] : undefined;
  return (
    <>
      {Via && message.isCreatedByUser && (
        <span
          className="text-text-tertiary mt-1 inline-flex items-center gap-1 text-xs"
          data-testid="assistant-via"
        >
          <Via className="h-3 w-3" aria-hidden="true" />
          <span className="sr-only">
            {localize(`com_assistant_via_${meta.via}` as 'com_assistant_via_talk')}
          </span>
          {meta.context && (
            <span className="min-w-0 truncate" data-testid="assistant-context">
              {contextWords(localize, meta.context)}
            </span>
          )}
        </span>
      )}
      {meta.reminder && <ReminderCard reminder={meta.reminder} />}
      {meta.handoff && (
        <div className={card} data-testid="assistant-work-card">
          <Briefcase className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1 basis-40 truncate">{meta.handoff.title}</span>
          <span className="text-text-secondary border-border-light rounded-full border px-2 py-0.5 text-xs">
            {localize(`com_assistant_work_${meta.handoff.state}` as 'com_assistant_work_queued')}
          </span>
        </div>
      )}
      {meta.cards?.map((c, i) =>
        c.type === 'reminder_for_other' ? <ForOtherCard key={i} c={c} /> : null,
      )}
    </>
  );
}
