import { useId, useState } from 'react';
import { useRecoilValue } from 'recoil';
import { useNavigate } from 'react-router-dom';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { Button, TooltipAnchor } from '@librechat/client';
import { Constants } from 'librechat-data-provider';
import type { TPersona } from 'librechat-data-provider';
import { usePersonasQuery, useDeletePersonaMutation } from 'librechat-data-provider/react-query';
import { PanelContent, PanelHeader } from '~/components/ui';
import ConversationPersonas from './ConversationPersonas';
import PersonaAvatar from './PersonaAvatar';
import PersonaDialog from './PersonaDialog';
import PersonaReadAloudToggle from './PersonaReadAloudToggle';
import { useLocalize } from '~/hooks';
import store from '~/store';

/**
 * Personas section of the sidebar: the user's personas (opening one opens its home chat)
 * and the personas of the open conversation. With a home chat open, `memoryTab` renders
 * that persona's memory.
 */
export default function PersonasPanel({
  memoryTab,
}: {
  memoryTab?: (persona: TPersona) => React.ReactNode;
}) {
  const localize = useLocalize();
  const headingId = useId();
  const navigate = useNavigate();
  const conversationId = useRecoilValue(store.conversationIdByIndex(0));
  const { data: personas = [], isLoading } = usePersonasQuery();
  const remove = useDeletePersonaMutation();
  const [editing, setEditing] = useState<TPersona | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);

  const openDialog = (persona: TPersona | null) => {
    setEditing(persona);
    setDialogOpen(true);
  };
  const isHome = personas.some((p) => p.homeConversationId === conversationId);
  const inConversation = !!conversationId && conversationId !== Constants.NEW_CONVO && !isHome;
  const homePersona = personas.find((p) => p.homeConversationId === conversationId);

  return (
    <div
      role="region"
      aria-labelledby={headingId}
      className="flex h-full w-full flex-col overflow-hidden pt-2"
      data-testid="personas-panel"
    >
      <PanelHeader
        title={localize('com_ui_personas')}
        titleId={headingId}
        action={
          <TooltipAnchor
            description={localize('com_ui_persona_new')}
            side="bottom"
            render={
              <Button
                variant="ghost"
                size="icon"
                className="touch:size-10 size-8 shrink-0"
                aria-label={localize('com_ui_persona_new')}
                onClick={() => openDialog(null)}
              >
                <Plus className="size-4" aria-hidden="true" />
              </Button>
            }
          />
        }
      />
      <PanelContent isLoading={isLoading} skeleton={null} className="space-y-4 px-3 pb-3">
        {personas.length === 0 ? (
          <p className="text-text-secondary text-sm">{localize('com_ui_personas_empty')}</p>
        ) : (
          <ul className="space-y-1" aria-label={localize('com_ui_personas')}>
            {personas.map((persona) => (
              <li
                key={persona.personaId}
                className="hover:bg-surface-hover group flex items-center gap-2 rounded-lg px-1 py-1"
              >
                <button
                  type="button"
                  className="flex min-w-0 flex-1 items-center gap-2 text-left"
                  aria-current={persona.homeConversationId === conversationId ? 'page' : undefined}
                  onClick={() => navigate(`/c/${persona.homeConversationId}`)}
                >
                  <PersonaAvatar persona={persona} size="lg" />
                  <span className="min-w-0">
                    <span className="text-text-primary block truncate text-sm font-medium">
                      {persona.name}
                    </span>
                    <span className="text-text-secondary block truncate text-xs">
                      {persona.agentId ? localize('com_ui_persona_agent') : persona.model}
                    </span>
                  </span>
                </button>
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-7"
                  aria-label={`${localize('com_ui_edit')} ${persona.name}`}
                  onClick={() => openDialog(persona)}
                >
                  <Pencil className="size-4" aria-hidden="true" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-7"
                  aria-label={`${localize('com_ui_delete')} ${persona.name}`}
                  onClick={() => {
                    if (window.confirm(localize('com_ui_persona_delete_confirm'))) {
                      remove.mutate(persona.personaId);
                    }
                  }}
                >
                  <Trash2 className="size-4" aria-hidden="true" />
                </Button>
              </li>
            ))}
          </ul>
        )}
        {memoryTab && homePersona && (
          <section data-testid="persona-memory-slot" className="border-border-light border-t pt-3">
            <h3 className="text-text-primary mb-2 text-sm font-semibold">
              {localize('com_ui_memories')} - {homePersona.name}
            </h3>
            {memoryTab(homePersona)}
          </section>
        )}
        {(inConversation || isHome) && (
          <section className="border-border-light border-t pt-3">
            <PersonaReadAloudToggle conversationId={conversationId as string} />
          </section>
        )}
        {inConversation && (
          <section className="border-border-light border-t pt-3">
            <ConversationPersonas conversationId={conversationId as string} />
          </section>
        )}
      </PanelContent>
      <PersonaDialog open={dialogOpen} onOpenChange={setDialogOpen} persona={editing} />
    </div>
  );
}
