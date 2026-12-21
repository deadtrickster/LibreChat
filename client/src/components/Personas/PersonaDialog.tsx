import { useEffect, useMemo, useState } from 'react';
import { isAgentsEndpoint, isAssistantsEndpoint } from 'librechat-data-provider';
import { Button, Input, Label, OGDialog, OGDialogTemplate, Spinner } from '@librechat/client';
import {
  useCreatePersonaMutation,
  useUpdatePersonaMutation,
} from 'librechat-data-provider/react-query';
import type {
  TPersona,
  TPersonaSpec,
  TPersonaVoices,
  TPersonaCreated,
} from 'librechat-data-provider';
import { useGetEndpointsQuery, useListAgentsQuery, useVoicesQuery } from '~/data-provider';
import { useModelCatalog } from '~/data-provider/Endpoints/models';
import { personaSpeaker, speakPersonaText } from '~/hooks/Audio/personaSpeaker';
import { useLocalize } from '~/hooks';

const NAME_PATTERN = /^[\p{L}\p{N}_.-](?:[\p{L}\p{N}_. -]*[\p{L}\p{N}_.-])?$/u;
const HANDLE_PATTERN = /^[\p{L}\p{N}_.-]{1,40}$/u;

/** The handle a persona without one gets: the first word of its display name. */
function defaultHandle(name: string): string {
  const first = name.trim().split(/\s+/).filter(Boolean)[0] ?? '';
  return first.replace(/[^\p{L}\p{N}_.-]/gu, '').slice(0, 40);
}

/** Aliases typed as a comma-separated list. */
function parseAliases(text: string): string[] {
  return text
    .split(',')
    .map((alias) => alias.trim().replace(/\s+/g, ' '))
    .filter(Boolean);
}
const selectClass =
  'border-border-medium bg-surface-primary text-text-primary h-10 w-full rounded-lg border px-2 text-sm';

const VOICE_KEYS = ['ru', 'en', 'de', 'all'] as const;
type VoiceKey = (typeof VOICE_KEYS)[number];
/** Each language named in itself. */
const VOICE_LABELS: Record<Exclude<VoiceKey, 'all'>, string> = {
  ru: 'Русский',
  en: 'English',
  de: 'Deutsch',
};
const GREETINGS: Record<VoiceKey, (name: string) => string> = {
  ru: (name) => `Привет! Меня зовут ${name}.`,
  en: (name) => `Hi! My name is ${name}.`,
  de: (name) => `Hallo! Ich heiße ${name}.`,
  all: (name) => `Hi! My name is ${name}.`,
};

/** Voices named for a language come first in its list; the rest follow. */
function voicesFor(key: VoiceKey, voices: string[]): string[] {
  if (key === 'all') {
    return voices;
  }
  const own = voices.filter((v) => v.startsWith(`${key}-`));
  return own.length ? own : voices;
}

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  persona?: TPersona | null;
  onSaved?: (result: TPersona | TPersonaCreated) => void;
};

/** Create or edit a persona: name, avatar, endpoint/model or agent, instructions. */
export default function PersonaDialog({ open, onOpenChange, persona, onSaved }: Props) {
  const localize = useLocalize();
  const { data: endpointsConfig = {} } = useGetEndpointsQuery();
  const { data: agents } = useListAgentsQuery(undefined, { enabled: open });
  const create = useCreatePersonaMutation();
  const update = useUpdatePersonaMutation();

  const [name, setName] = useState('');
  const [handle, setHandle] = useState('');
  const [aliases, setAliases] = useState('');
  const [avatar, setAvatar] = useState('');
  const [mode, setMode] = useState<'model' | 'agent'>('model');
  const [endpoint, setEndpoint] = useState('');
  const [model, setModel] = useState('');
  const [agentId, setAgentId] = useState('');
  const [instructions, setInstructions] = useState('');
  const [fastEndpoint, setFastEndpoint] = useState('');
  const [fastModel, setFastModel] = useState('');
  const [voices, setVoices] = useState<TPersonaVoices>({});
  const [error, setError] = useState('');
  const { data: voiceNames = [] } = useVoicesQuery();

  useEffect(() => {
    if (!open) {
      return;
    }
    setName(persona?.name ?? '');
    setHandle(persona?.handle ?? '');
    setAliases((persona?.aliases ?? []).join(', '));
    setAvatar(persona?.avatar ?? '');
    setMode(persona?.agentId ? 'agent' : 'model');
    setEndpoint(persona?.agentId ? '' : (persona?.endpoint ?? ''));
    setModel(persona?.model ?? '');
    setAgentId(persona?.agentId ?? '');
    setInstructions(persona?.instructions ?? '');
    setFastEndpoint(persona?.fast?.endpoint ?? '');
    setFastModel(persona?.fast?.model ?? '');
    setVoices(persona?.voices ?? {});
    setError('');
  }, [open, persona]);

  const endpoints = useMemo(
    () =>
      Object.keys(endpointsConfig ?? {}).filter(
        (key) => !isAgentsEndpoint(key) && !isAssistantsEndpoint(key) && endpointsConfig?.[key],
      ),
    [endpointsConfig],
  );
  /* The dialog is opened on purpose, so it asks each listed endpoint for its models now
     instead of waiting for the idle catalog the chat uses. */
  const { data: modelsConfig } = useModelCatalog({ enabled: open }, { eager: true, endpoints });
  const models = useMemo(
    () => (endpoint ? (modelsConfig?.[endpoint] ?? []) : []),
    [endpoint, modelsConfig],
  );
  const fastModels = useMemo(
    () => (fastEndpoint ? (modelsConfig?.[fastEndpoint] ?? []) : []),
    [fastEndpoint, modelsConfig],
  );
  const agentList = agents?.data ?? [];

  const nameValid = NAME_PATTERN.test(name.trim());
  const effectiveHandle = handle.trim() || defaultHandle(name);
  const handleValid = HANDLE_PATTERN.test(effectiveHandle);
  const aliasList = parseAliases(aliases);
  const aliasesValid = aliasList.every((alias) => alias.length <= 60);
  const targetValid = mode === 'agent' ? !!agentId : !!endpoint && !!model;
  const busy = create.isLoading || update.isLoading;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!nameValid || !handleValid || !aliasesValid || !targetValid) {
      return;
    }
    const chosen = Object.fromEntries(
      Object.entries(voices).filter(([, voice]) => !!voice),
    ) as TPersonaVoices;
    const hasVoices = Object.keys(chosen).length > 0;
    const spec: TPersonaSpec = {
      name: name.trim(),
      handle: effectiveHandle,
      aliases: aliasList.length > 0 ? aliasList : [effectiveHandle],
      avatar: avatar.trim() || null,
      instructions,
      fast:
        fastEndpoint && fastModel
          ? {
              endpoint: fastEndpoint,
              model: fastModel,
              endpointType: endpointsConfig?.[fastEndpoint]?.type ?? null,
            }
          : null,
      ...(hasVoices || persona?.voices ? { voices: hasVoices ? chosen : null } : {}),
      ...(mode === 'agent'
        ? { agentId }
        : {
            endpoint,
            model,
            endpointType: endpointsConfig?.[endpoint]?.type ?? null,
            agentId: null,
          }),
    };
    try {
      const result = persona
        ? await update.mutateAsync({ personaId: persona.personaId, spec })
        : await create.mutateAsync(spec);
      onSaved?.(result);
      onOpenChange(false);
    } catch (err) {
      const message = (err as { response?: { data?: { error?: string } } })?.response?.data?.error;
      setError(message ?? localize('com_ui_error'));
    }
  };

  const preview = (key: VoiceKey) => {
    const voice = voices[key];
    if (!voice) {
      return;
    }
    personaSpeaker.stop();
    speakPersonaText({
      messageId: `preview:${key}:${Date.now()}`,
      text: GREETINGS[key](name.trim() || 'Vega'),
      done: true,
      voices: { all: voice },
      fallbackVoice: voice,
    });
  };

  return (
    <OGDialog open={open} onOpenChange={onOpenChange}>
      <OGDialogTemplate
        title={localize(persona ? 'com_ui_persona_edit' : 'com_ui_persona_new')}
        showCloseButton={false}
        className="w-11/12 max-w-lg"
        main={
          <form
            id="persona-form"
            onSubmit={submit}
            className="space-y-3"
            data-testid="persona-dialog"
          >
            <div className="space-y-1">
              <Label htmlFor="persona-name">{localize('com_ui_name')}</Label>
              <Input
                id="persona-name"
                value={name}
                maxLength={60}
                aria-invalid={name.length > 0 && !nameValid}
                onChange={(e) => setName(e.target.value)}
              />
              <p className="text-text-secondary text-xs">{localize('com_ui_persona_name_hint')}</p>
            </div>
            <div className="grid gap-2 sm:grid-cols-2">
              <div className="space-y-1">
                <Label htmlFor="persona-handle">{localize('com_ui_persona_handle')}</Label>
                <Input
                  id="persona-handle"
                  value={handle}
                  maxLength={40}
                  placeholder={defaultHandle(name)}
                  aria-invalid={handle.length > 0 && !handleValid}
                  onChange={(e) => setHandle(e.target.value)}
                />
                <p className="text-text-secondary text-xs">
                  {localize('com_ui_persona_handle_hint')}
                </p>
              </div>
              <div className="space-y-1">
                <Label htmlFor="persona-aliases">{localize('com_ui_persona_aliases')}</Label>
                <Input
                  id="persona-aliases"
                  value={aliases}
                  placeholder="Darwin, Дарвин, Strix"
                  aria-invalid={!aliasesValid}
                  onChange={(e) => setAliases(e.target.value)}
                />
                <p className="text-text-secondary text-xs">
                  {localize('com_ui_persona_aliases_hint')}
                </p>
              </div>
            </div>
            <div className="space-y-1">
              <Label htmlFor="persona-avatar">{localize('com_ui_persona_avatar')}</Label>
              <Input
                id="persona-avatar"
                value={avatar}
                placeholder="https://..."
                onChange={(e) => setAvatar(e.target.value)}
              />
            </div>
            <div className="flex gap-2" role="radiogroup">
              {(['model', 'agent'] as const).map((value) => (
                <label key={value} className="flex items-center gap-1 text-sm">
                  <input
                    type="radio"
                    name="persona-mode"
                    checked={mode === value}
                    onChange={() => setMode(value)}
                  />
                  {localize(value === 'model' ? 'com_ui_persona_model' : 'com_ui_persona_agent')}
                </label>
              ))}
            </div>
            {mode === 'model' ? (
              <div className="grid gap-2 sm:grid-cols-2">
                <div className="space-y-1">
                  <Label htmlFor="persona-endpoint">{localize('com_ui_persona_endpoint')}</Label>
                  <select
                    id="persona-endpoint"
                    className={selectClass}
                    value={endpoint}
                    onChange={(e) => {
                      setEndpoint(e.target.value);
                      setModel('');
                    }}
                  >
                    <option value="">-</option>
                    {endpoints.map((key) => (
                      <option key={key} value={key}>
                        {key}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="space-y-1">
                  <Label htmlFor="persona-model">{localize('com_ui_model')}</Label>
                  <select
                    id="persona-model"
                    className={selectClass}
                    value={model}
                    disabled={!endpoint}
                    onChange={(e) => setModel(e.target.value)}
                  >
                    <option value="">-</option>
                    {models.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            ) : (
              <div className="space-y-1">
                <Label htmlFor="persona-agent">{localize('com_ui_persona_agent')}</Label>
                <select
                  id="persona-agent"
                  className={selectClass}
                  value={agentId}
                  onChange={(e) => setAgentId(e.target.value)}
                >
                  <option value="">-</option>
                  {agentList.map((agent) => (
                    <option key={agent.id} value={agent.id}>
                      {agent.name ?? agent.id}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <div className="grid gap-2 sm:grid-cols-2">
              <div className="space-y-1">
                <Label htmlFor="persona-fast-endpoint">
                  {localize('com_ui_persona_fast_endpoint')}
                </Label>
                <select
                  id="persona-fast-endpoint"
                  className={selectClass}
                  value={fastEndpoint}
                  onChange={(e) => {
                    setFastEndpoint(e.target.value);
                    setFastModel('');
                  }}
                >
                  <option value="">{localize('com_ui_persona_fast_none')}</option>
                  {endpoints.map((key) => (
                    <option key={key} value={key}>
                      {key}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1">
                <Label htmlFor="persona-fast-model">{localize('com_ui_persona_fast_model')}</Label>
                <select
                  id="persona-fast-model"
                  className={selectClass}
                  value={fastModel}
                  disabled={!fastEndpoint}
                  onChange={(e) => setFastModel(e.target.value)}
                >
                  <option value="">-</option>
                  {fastModels.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="space-y-1">
              <Label htmlFor="persona-instructions">
                {localize('com_ui_persona_instructions')}
              </Label>
              <textarea
                id="persona-instructions"
                className="border-border-medium bg-surface-primary text-text-primary min-h-28 w-full rounded-lg border p-2 text-sm"
                value={instructions}
                onChange={(e) => setInstructions(e.target.value)}
              />
            </div>
            {voiceNames.length > 0 && (
              <fieldset className="space-y-2" data-testid="persona-voices">
                <legend className="text-text-primary text-sm font-medium">
                  {localize('com_ui_persona_voices')}
                </legend>
                <p className="text-text-secondary text-xs">
                  {localize('com_ui_persona_voices_hint')}
                </p>
                <div className="grid gap-2 sm:grid-cols-2">
                  {VOICE_KEYS.map((key) => {
                    const label =
                      key === 'all' ? localize('com_ui_persona_voice_all') : VOICE_LABELS[key];
                    return (
                      <div key={key} className="space-y-1">
                        <Label htmlFor={`persona-voice-${key}`}>{label}</Label>
                        <div className="flex gap-1">
                          <select
                            id={`persona-voice-${key}`}
                            className={selectClass}
                            value={voices[key] ?? ''}
                            onChange={(e) => setVoices((v) => ({ ...v, [key]: e.target.value }))}
                          >
                            <option value="">-</option>
                            {voicesFor(key, voiceNames).map((v) => (
                              <option key={v} value={v}>
                                {v}
                              </option>
                            ))}
                          </select>
                          <Button
                            type="button"
                            variant="outline"
                            disabled={!voices[key]}
                            aria-label={`${localize('com_ui_persona_voice_preview')} ${label}`}
                            onClick={() => preview(key)}
                          >
                            ▶
                          </Button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </fieldset>
            )}
            {error && (
              <p role="alert" className="text-status-error-strong text-sm">
                {error}
              </p>
            )}
          </form>
        }
        buttons={
          <Button
            type="submit"
            form="persona-form"
            variant="submit"
            disabled={!nameValid || !handleValid || !aliasesValid || !targetValid || busy}
          >
            {busy ? (
              <Spinner className="size-4" />
            ) : (
              localize(persona ? 'com_ui_save' : 'com_ui_create')
            )}
          </Button>
        }
      />
    </OGDialog>
  );
}
