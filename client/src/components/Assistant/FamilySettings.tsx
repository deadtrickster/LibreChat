import { X } from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  Button,
  Dropdown,
  Input,
  OGDialog,
  OGDialogContent,
  OGDialogHeader,
  OGDialogTitle,
  Radio,
} from '@librechat/client';
import type { FamilyKid, SafetyLevel, SafetyOverrides } from '~/data-provider/Assistant';
import {
  useAssistantMeQuery,
  useKidChatQuery,
  useKidSearchesQuery,
  useKidSettingsMutation,
  useNameKidAssistantMutation,
  useRenameAssistantMutation,
} from '~/data-provider/Assistant';
import { useLocalize } from '~/hooks';
import { contextWords } from './contextWords';

const LEVELS: SafetyLevel[] = ['strict', 'standard', 'relaxed'];

function NameField({
  value,
  onSave,
  testId,
  busy,
}: {
  value: string;
  onSave: (name: string) => void;
  testId: string;
  busy: boolean;
}) {
  const localize = useLocalize();
  const [name, setName] = useState(value);
  useEffect(() => setName(value), [value]);
  return (
    <form
      className="flex flex-wrap items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (name.trim() && name.trim() !== value) {
          onSave(name.trim());
        }
      }}
    >
      <Input
        className="w-48"
        value={name}
        maxLength={40}
        onChange={(e) => setName(e.target.value)}
        aria-label={localize('com_assistant_name')}
        data-testid={`${testId}-input`}
      />
      <Button
        type="submit"
        size="sm"
        className="max-md:min-h-10"
        variant="outline"
        disabled={busy || !name.trim() || name.trim() === value}
        data-testid={`${testId}-save`}
      >
        {localize('com_ui_save')}
      </Button>
    </form>
  );
}

function KidRecord({
  kid,
  kind,
  open,
  onOpenChange,
}: {
  kid: FamilyKid;
  kind: 'chat' | 'searches';
  open: boolean;
  onOpenChange: (o: boolean) => void;
}) {
  const localize = useLocalize();
  const chat = useKidChatQuery(kid.userId, open && kind === 'chat');
  const searches = useKidSearchesQuery(kid.userId, open && kind === 'searches');
  return (
    <OGDialog open={open} onOpenChange={onOpenChange}>
      <OGDialogContent
        showCloseButton={false}
        className="max-h-[90dvh] w-11/12 max-w-2xl overflow-y-auto"
        data-testid={`assistant-kid-${kind}`}
      >
        <OGDialogHeader className="flex min-w-0 flex-row items-center justify-between gap-2 text-start">
          <OGDialogTitle>
            {localize(
              kind === 'chat' ? 'com_assistant_kid_chat_title' : 'com_assistant_kid_searches_title',
              { 0: kid.name },
            )}
          </OGDialogTitle>
          <button
            type="button"
            onClick={() => onOpenChange(false)}
            className="text-text-secondary hover:bg-surface-hover focus-visible:ring-text-primary inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg focus-visible:ring-2 focus-visible:outline-hidden"
            aria-label={localize('com_ui_close')}
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </OGDialogHeader>
        <p className="text-text-secondary text-xs">{localize('com_assistant_read_only')}</p>
        {kind === 'chat' ? (
          <ul className="flex min-w-0 flex-col gap-2 text-sm">
            {(chat.data?.messages ?? []).map((m) => (
              <li
                key={m.messageId}
                className={m.isCreatedByUser ? 'text-text-primary' : 'text-text-secondary'}
              >
                {m.isCreatedByUser && m.context && (
                  <span
                    className="text-text-tertiary block text-xs"
                    data-testid="assistant-kid-chat-context"
                  >
                    {contextWords(localize, m.context)}
                  </span>
                )}
                <span className="font-medium">{m.isCreatedByUser ? kid.name : m.sender}: </span>
                {m.text}
              </li>
            ))}
            {chat.data?.messages.length === 0 && (
              <li className="text-text-secondary text-xs">
                {localize('com_assistant_nothing_yet')}
              </li>
            )}
          </ul>
        ) : (
          <ul
            className="flex min-w-0 flex-col gap-1.5 text-sm"
            data-testid="assistant-kid-search-log"
          >
            {(searches.data?.entries ?? []).map((e) => (
              <li key={e.id} className="flex flex-wrap gap-x-2" data-result={e.result}>
                <span className="text-text-secondary text-xs tabular-nums">
                  {new Date(e.ts).toLocaleString()}
                </span>
                <span className="min-w-0 break-all">
                  {e.tool === 'web_search' ? `“${e.query}”` : e.url}
                </span>
                <span
                  className={e.result === 'blocked' ? 'text-status-error' : 'text-text-secondary'}
                >
                  {localize(
                    e.result === 'blocked' ? 'com_assistant_blocked' : 'com_assistant_allowed',
                  )}
                  {e.reason ? ` · ${e.reason}` : ''}
                </span>
              </li>
            ))}
            {searches.data?.entries.length === 0 && (
              <li className="text-text-secondary text-xs">
                {localize('com_assistant_nothing_yet')}
              </li>
            )}
          </ul>
        )}
      </OGDialogContent>
    </OGDialog>
  );
}

function KidSettings({ kid }: { kid: FamilyKid }) {
  const localize = useLocalize();
  const save = useKidSettingsMutation(kid.userId);
  const nameKid = useNameKidAssistantMutation(kid.userId);
  const [record, setRecord] = useState<'chat' | 'searches' | null>(null);
  const overrides = kid.safety.overrides ?? {};
  const setOverride = (key: keyof SafetyOverrides, value: string) =>
    save.mutate({ overrides: { ...overrides, [key]: value === 'level' ? undefined : value } });
  const option = (key: keyof SafetyOverrides, values: string[]) => [
    {
      value: 'level',
      label: localize('com_assistant_by_level', { 0: String(kid.effective[key as 'safeSearch']) }),
    },
    ...values.map((v) => ({
      value: v,
      label: localize(`com_assistant_opt_${v}` as 'com_assistant_opt_off'),
    })),
  ];
  return (
    <div
      className="border-border-light flex flex-col gap-3 rounded-xl border p-3"
      data-testid={`assistant-kid-${kid.userId}`}
    >
      <div className="text-text-primary text-sm font-medium">{kid.name}</div>
      <div className="flex flex-col gap-1">
        <span className="text-text-secondary text-xs">
          {localize('com_assistant_kid_name_label')}
        </span>
        <NameField
          value={nameKid.data?.name ?? kid.assistantName ?? ''}
          onSave={(name) => nameKid.mutate(name)}
          testId={`assistant-kid-name-${kid.userId}`}
          busy={nameKid.isLoading}
        />
        {nameKid.isSuccess && (
          <span className="text-text-secondary text-xs">
            {localize('com_assistant_named', { 0: nameKid.data?.name ?? '' })}
          </span>
        )}
      </div>
      <div className="flex flex-col gap-1.5">
        <span className="text-text-secondary text-xs" id={`safety-${kid.userId}`}>
          {localize('com_assistant_safety_level')}
        </span>
        <Radio
          wrap
          size="sm"
          buttonClassName="max-md:min-h-10"
          value={kid.safety.level}
          options={LEVELS.map((l) => ({
            value: l,
            label: localize(`com_assistant_level_${l}` as 'com_assistant_level_strict'),
          }))}
          onChange={(level) => save.mutate({ level: level as SafetyLevel })}
          disabled={save.isLoading}
          aria-labelledby={`safety-${kid.userId}`}
        />
        <p
          className="text-text-secondary text-xs"
          data-testid={`assistant-level-help-${kid.userId}`}
        >
          {localize(
            `com_assistant_level_${kid.safety.level}_help` as 'com_assistant_level_strict_help',
          )}
        </p>
      </div>
      <div className="flex flex-wrap gap-3">
        {(
          [
            ['safeSearch', ['off', 'moderate', 'strict']],
            ['fetchFilter', ['off', 'check', 'allowlist']],
            ['notify', ['none', 'every_search']],
          ] as Array<[keyof SafetyOverrides, string[]]>
        ).map(([key, values]) => (
          <div key={key} className="flex flex-col gap-1 text-xs">
            <span className="text-text-secondary" id={`ovr-${key}-${kid.userId}`}>
              {localize(`com_assistant_ovr_${key}` as 'com_assistant_ovr_notify')}
            </span>
            <Dropdown
              value={(overrides[key] as string | undefined) ?? 'level'}
              options={option(key, values)}
              onChange={(v) => setOverride(key, v as string)}
              sizeClasses="w-[170px]"
              triggerClassName="max-md:min-h-10"
              aria-labelledby={`ovr-${key}-${kid.userId}`}
              testId={`assistant-ovr-${key}-${kid.userId}`}
            />
          </div>
        ))}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          className="max-md:min-h-10"
          variant="outline"
          onClick={() => setRecord('chat')}
          data-testid={`assistant-kid-chat-open-${kid.userId}`}
        >
          {localize('com_assistant_view_chat')}
        </Button>
        <Button
          size="sm"
          className="max-md:min-h-10"
          variant="outline"
          onClick={() => setRecord('searches')}
          data-testid={`assistant-kid-searches-open-${kid.userId}`}
        >
          {localize('com_assistant_view_searches')}
        </Button>
      </div>
      {record && (
        <KidRecord kid={kid} kind={record} open onOpenChange={(o) => !o && setRecord(null)} />
      )}
    </div>
  );
}

/** Account › Family: one's own assistant, a kid's view of their level, a guardian's kids. */
export default function FamilySettings() {
  const localize = useLocalize();
  const { data: me } = useAssistantMeQuery();
  const rename = useRenameAssistantMutation();
  if (!me) {
    return null;
  }
  const { family, profile } = me;
  if (family.role === 'kid') {
    const level = family.safety?.level ?? 'standard';
    return (
      <div className="flex flex-col gap-2 text-sm" data-testid="assistant-family-kid">
        <div>
          {localize('com_assistant_your_assistant')}:{' '}
          <span className="font-medium">{profile.name}</span>
        </div>
        <div data-testid="assistant-kid-level">
          {localize('com_assistant_safety_level')}:{' '}
          <span className="font-medium">
            {localize(`com_assistant_level_${level}` as 'com_assistant_level_strict')}
          </span>
        </div>
        <p className="text-text-secondary text-xs">{localize('com_assistant_kid_level_note')}</p>
        {family.supervised && (
          <p className="text-text-secondary text-xs">{localize('com_assistant_kid_notice')}</p>
        )}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-4" data-testid="assistant-family">
      <div className="flex flex-col gap-1">
        <span className="text-text-primary text-sm">
          {localize('com_assistant_your_assistant')}
        </span>
        <NameField
          value={profile.name}
          onSave={(name) => rename.mutate(name)}
          testId="assistant-name"
          busy={rename.isLoading}
        />
      </div>
      {family.kids.length > 0 && (
        <div className="flex flex-col gap-3">
          <span className="text-text-primary text-sm">{localize('com_assistant_kids')}</span>
          {family.kids.map((kid) => (
            <KidSettings key={kid.userId} kid={kid} />
          ))}
        </div>
      )}
    </div>
  );
}
