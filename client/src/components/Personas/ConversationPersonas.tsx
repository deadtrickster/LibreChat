import { useMemo } from 'react';
import { Pause, Play, Plus, X } from 'lucide-react';
import { Button } from '@librechat/client';
import {
  usePersonasQuery,
  usePersonaFloorQuery,
  useConversationPersonasQuery,
  useUpdatePersonaFloorMutation,
  useAddConversationPersonaMutation,
  useRemoveConversationPersonaMutation,
} from 'librechat-data-provider/react-query';
import PersonaAvatar from './PersonaAvatar';
import { useLocalize } from '~/hooks';

type Props = {
  conversationId: string;
  /** Owner of the conversation: may add, remove and pause */
  canManage?: boolean;
};

/**
 * The personas of one conversation, with add/remove from the user's own personas and the
 * floor controls. Drop-in for an invite dialog tab or a side panel.
 */
export default function ConversationPersonas({ conversationId, canManage = true }: Props) {
  const localize = useLocalize();
  const { data: present = [] } = useConversationPersonasQuery(conversationId);
  const { data: mine = [] } = usePersonasQuery({ enabled: canManage });
  const { data: floor } = usePersonaFloorQuery(conversationId);
  const add = useAddConversationPersonaMutation(conversationId);
  const remove = useRemoveConversationPersonaMutation(conversationId);
  const updateFloor = useUpdatePersonaFloorMutation(conversationId);

  const addable = useMemo(() => {
    const here = new Set(present.map((p) => p.personaId));
    return mine.filter((p) => !here.has(p.personaId) && p.homeConversationId !== conversationId);
  }, [mine, present, conversationId]);

  return (
    <div className="space-y-3" data-testid="conversation-personas">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-text-primary text-sm font-semibold">
          {localize('com_ui_personas_here')}
        </h3>
        {canManage && floor && (
          <Button
            variant="ghost"
            size="sm"
            aria-pressed={floor.paused}
            onClick={() => updateFloor.mutate({ paused: !floor.paused })}
          >
            {floor.paused ? (
              <Play className="mr-1 size-4" aria-hidden="true" />
            ) : (
              <Pause className="mr-1 size-4" aria-hidden="true" />
            )}
            {localize(floor.paused ? 'com_ui_personas_resume' : 'com_ui_personas_pause')}
          </Button>
        )}
      </div>
      {present.length === 0 ? (
        <p className="text-text-secondary text-sm">{localize('com_ui_personas_none_here')}</p>
      ) : (
        <ul className="space-y-1">
          {present.map((persona) => (
            <li key={persona.personaId} className="flex items-center gap-2">
              <PersonaAvatar persona={persona} size="md" />
              <span className="text-text-primary min-w-0 flex-1 truncate text-sm">
                {persona.name}
              </span>
              {canManage && (
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-7"
                  aria-label={`${localize('com_ui_persona_remove')} ${persona.name}`}
                  onClick={() => remove.mutate(persona.personaId)}
                >
                  <X className="size-4" aria-hidden="true" />
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {canManage && addable.length > 0 && (
        <div className="space-y-1">
          <p className="text-text-secondary text-xs">{localize('com_ui_persona_add')}</p>
          <ul className="space-y-1">
            {addable.map((persona) => (
              <li key={persona.personaId}>
                <button
                  type="button"
                  className="hover:bg-surface-hover flex w-full items-center gap-2 rounded-lg px-1 py-1 text-left text-sm"
                  onClick={() => add.mutate(persona.personaId)}
                >
                  <Plus className="size-4 shrink-0" aria-hidden="true" />
                  <PersonaAvatar persona={persona} size="sm" />
                  <span className="truncate">{persona.name}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {canManage && floor && (
        <details className="text-sm">
          <summary className="text-text-secondary cursor-pointer text-xs">
            {localize('com_ui_persona_floor_settings')}
          </summary>
          <div className="mt-2 grid grid-cols-2 gap-2">
            <label className="flex flex-col gap-1 text-xs">
              {localize('com_ui_persona_threshold')}
              <input
                type="number"
                min={0}
                max={1}
                step={0.05}
                defaultValue={floor.threshold}
                className="border-border-medium bg-surface-primary rounded border px-1 py-0.5"
                onBlur={(e) => updateFloor.mutate({ threshold: Number(e.target.value) })}
              />
            </label>
            <label className="flex flex-col gap-1 text-xs">
              {localize('com_ui_persona_budget')}
              <input
                type="number"
                min={0}
                max={50}
                defaultValue={floor.budget}
                className="border-border-medium bg-surface-primary rounded border px-1 py-0.5"
                onBlur={(e) => updateFloor.mutate({ budget: Number(e.target.value) })}
              />
            </label>
            <label className="flex flex-col gap-1 text-xs">
              {localize('com_ui_persona_cooldown')}
              <input
                type="number"
                min={0}
                defaultValue={Math.round(floor.cooldownMs / 1000)}
                className="border-border-medium bg-surface-primary rounded border px-1 py-0.5"
                onBlur={(e) => updateFloor.mutate({ cooldownMs: Number(e.target.value) * 1000 })}
              />
            </label>
            <label className="col-span-2 flex flex-col gap-1 text-xs">
              {localize('com_ui_persona_decider')}
              <input
                placeholder="endpoint/model"
                defaultValue={
                  floor.decider ? `${floor.decider.endpoint}/${floor.decider.model}` : ''
                }
                className="border-border-medium bg-surface-primary rounded border px-1 py-0.5"
                onBlur={(e) => {
                  const value = e.target.value.trim();
                  const slash = value.indexOf('/');
                  updateFloor.mutate({
                    decider:
                      slash > 0
                        ? { endpoint: value.slice(0, slash), model: value.slice(slash + 1) }
                        : null,
                  });
                }}
              />
            </label>
          </div>
        </details>
      )}
    </div>
  );
}
