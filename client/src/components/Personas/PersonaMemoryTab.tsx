import { TrashIcon, disabledInkClasses } from '@librechat/client';
import type { MemoryFact, MemoryGroup } from '~/data-provider/PersonaMemory';
import { useDeletePersonaFactMutation, usePersonaMemoryQuery } from '~/data-provider/PersonaMemory';
import { useLocalize } from '~/hooks';

function groupTitle(group: MemoryGroup, fallback: string) {
  return group.person ? (group.person.name ?? group.person.id) : fallback;
}

function factMeta(fact: MemoryFact) {
  const speaker = fact.saidBy[0];
  return [
    fact.kind,
    speaker ? (speaker.name ?? speaker.id) : '',
    fact.validFrom ? fact.validFrom.slice(0, 10) : '',
  ]
    .filter(Boolean)
    .join(' · ');
}

/** The owner's view of a persona's memory: facts grouped by the person they are about. */
export default function PersonaMemoryTab({ personaId }: { personaId: string }) {
  const localize = useLocalize();
  const { data, isLoading, isError } = usePersonaMemoryQuery(personaId);
  const remove = useDeletePersonaFactMutation(personaId);

  if (isLoading) {
    return <div className="text-text-secondary p-4 text-sm">{localize('com_ui_loading')}</div>;
  }
  if (isError) {
    return (
      <div role="alert" className="text-status-error-strong p-4 text-sm">
        {localize('com_ui_persona_memory_error')}
      </div>
    );
  }
  const groups = data?.groups ?? [];
  if (!groups.length) {
    return (
      <div className="text-text-secondary p-4 text-sm">
        {localize('com_ui_persona_memory_empty')}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-4 p-2">
      {groups.map((group) => {
        const title = groupTitle(group, localize('com_ui_persona_memory_general'));
        return (
          <section key={group.person ? `${group.person.kind}/${group.person.id}` : '-'}>
            <h3 className="text-text-primary mb-1 text-sm font-semibold">{title}</h3>
            <ul className="flex flex-col gap-1" aria-label={title}>
              {group.facts.map((fact: MemoryFact) => (
                <li
                  key={fact.id}
                  className="border-border-light flex items-start justify-between gap-2 rounded-lg border px-3 py-2"
                >
                  <div className="min-w-0">
                    <p className="text-text-primary text-sm break-words">{fact.text}</p>
                    <p className="text-text-secondary text-xs">{factMeta(fact)}</p>
                  </div>
                  <button
                    type="button"
                    className={`hover:bg-surface-hover shrink-0 rounded p-1 disabled:opacity-50 ${disabledInkClasses}`}
                    aria-label={`${localize('com_ui_delete')}: ${fact.text}`}
                    disabled={remove.isLoading}
                    onClick={() => remove.mutate(fact.id)}
                  >
                    <TrashIcon className="size-4" aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
