import { useEffect, useState } from 'react';
import { Dropdown, useToastContext } from '@librechat/client';
import { useGetUserQuery, useUpdateUserPreferencesMutation } from '~/data-provider';
import { useLocalize } from '~/hooks';

/** Choices offered for auto-archiving single-question chats; 0 switches it off. */
export const QUIET_CHAT_ARCHIVE_CHOICES = [0, 7, 14, 30, 60, 90] as const;

export default function QuietChatArchiveDays() {
  const localize = useLocalize();
  const { showToast } = useToastContext();
  const { data: user } = useGetUserQuery();
  const savedDays = user?.personalization?.quietChatArchiveDays ?? 0;
  const [days, setDays] = useState<number>(savedDays);

  useEffect(() => {
    setDays(savedDays);
  }, [savedDays]);

  const mutation = useUpdateUserPreferencesMutation({
    onSuccess: () =>
      showToast({ message: localize('com_ui_preferences_updated'), status: 'success' }),
    onError: () => {
      setDays(savedDays);
      showToast({ message: localize('com_ui_error_updating_preferences'), status: 'error' });
    },
  });

  const handleChange = (value: string) => {
    const next = Number(value);
    if (!QUIET_CHAT_ARCHIVE_CHOICES.includes(next as (typeof QUIET_CHAT_ARCHIVE_CHOICES)[number])) {
      return;
    }
    setDays(next);
    mutation.mutate({ quietChatArchiveDays: next });
  };

  const options = QUIET_CHAT_ARCHIVE_CHOICES.map((candidate) => ({
    value: String(candidate),
    label:
      candidate === 0
        ? localize('com_nav_quiet_chat_archive_never')
        : localize('com_nav_quiet_chat_archive_days', { count: candidate }),
  }));

  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
      <div className="min-w-0">
        <div id="quiet-chat-archive-label" className="text-text-primary text-sm">
          {localize('com_nav_quiet_chat_archive')}
        </div>
        <p id="quiet-chat-archive-description" className="text-text-secondary mt-1 text-xs">
          {localize('com_nav_quiet_chat_archive_description')}
        </p>
      </div>
      <Dropdown
        value={String(days)}
        options={options}
        onChange={handleChange}
        disabled={mutation.isLoading}
        testId="quiet-chat-archive-days"
        aria-labelledby="quiet-chat-archive-label"
        aria-describedby="quiet-chat-archive-description"
        className="shrink-0"
        minWidth="14rem"
        triggerClassName="w-full sm:w-[12rem]"
      />
    </div>
  );
}
