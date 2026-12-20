import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { TPersona, TSocialMember } from 'librechat-data-provider';
import {
  useConversationMembersQuery,
  useConversationPersonasQuery,
} from 'librechat-data-provider/react-query';
import { findMentionQuery, applyMention, matchPersonas } from '~/components/Personas/mention';
import PersonaAvatar from '~/components/Personas/PersonaAvatar';
import MemberAvatar from './MemberAvatar';
import { memberKey, memberName } from './utils';
import { useLocalize } from '~/hooks';
import { cn } from '~/utils';

type MentionOption = { key: string; name: string; section: 'people' | 'personas' };

type Props = {
  conversationId: string | null | undefined;
  textAreaRef: React.RefObject<HTMLTextAreaElement | null>;
  /** Tests may pass the lists directly instead of mocking the queries. */
  members?: TSocialMember[];
  personas?: TPersona[];
};

function setTextareaValue(textarea: HTMLTextAreaElement, value: string, caret: number) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
  setter?.call(textarea, value);
  textarea.setSelectionRange(caret, caret);
  textarea.dispatchEvent(new Event('input', { bubbles: true }));
  textarea.focus();
}

const NO_MEMBERS: TSocialMember[] = [];
const NO_PERSONAS: TPersona[] = [];

/** The unified `@` popup: people in this chat and the personas in it, picked as `@Name`. */
export default function MentionInChat({ conversationId, textAreaRef, members, personas }: Props) {
  const localize = useLocalize();
  const usable = !!conversationId && conversationId !== 'new';
  const { data: fetchedMembers } = useConversationMembersQuery(conversationId ?? '', {
    enabled: members == null && usable,
  });
  const { data: fetchedPersonas } = useConversationPersonasQuery(conversationId, {
    enabled: personas == null && usable,
  });
  const memberList = members ?? fetchedMembers ?? NO_MEMBERS;
  const personaList = personas ?? fetchedPersonas ?? NO_PERSONAS;

  const people = useMemo(
    () =>
      memberList
        .filter((m) => m.role !== 'persona')
        .map((m) => ({ key: memberKey(m), name: memberName(m) })),
    [memberList],
  );
  const chatPersonas = useMemo(() => {
    if (personaList.length > 0) {
      return personaList.map((p) => ({ key: `persona:${p.personaId}`, name: p.name }));
    }
    return memberList
      .filter((m) => m.role === 'persona')
      .map((m) => ({ key: memberKey(m), name: memberName(m) }));
  }, [personaList, memberList]);

  const [mention, setMention] = useState<{ start: number; query: string } | null>(null);
  const [active, setActive] = useState(0);
  const dismissed = useRef<string | null>(null);

  const options = useMemo<MentionOption[]>(() => {
    if (!mention) {
      return [];
    }
    const matchedPeople = matchPersonas(people, mention.query);
    const matchedPersonas = matchPersonas(chatPersonas, mention.query);
    return [
      ...matchedPeople.map((p) => ({ ...p, section: 'people' as const })),
      ...matchedPersonas.map((p) => ({ ...p, section: 'personas' as const })),
    ];
  }, [mention, people, chatPersonas]);
  const open = options.length > 0;

  const refresh = useCallback(() => {
    const textarea = textAreaRef.current;
    if (!textarea) {
      setMention(null);
      return;
    }
    const found = findMentionQuery(textarea.value, textarea.selectionStart ?? 0, {
      allowAtStart: true,
    });
    const key = found ? `${found.start}:${found.query}` : null;
    if (key !== dismissed.current) {
      dismissed.current = null;
    }
    const next = dismissed.current ? null : found;
    setMention((prev) => {
      if (prev?.start === next?.start && prev?.query === next?.query) {
        return prev;
      }
      setActive(0);
      return next;
    });
  }, [textAreaRef]);

  const choose = useCallback(
    (option: MentionOption | undefined) => {
      const textarea = textAreaRef.current;
      if (!textarea || !mention || !option) {
        return;
      }
      const caret = textarea.selectionStart ?? textarea.value.length;
      const next = applyMention(textarea.value, mention.start, caret, option.name);
      setMention(null);
      setTextareaValue(textarea, next.text, next.caret);
    },
    [textAreaRef, mention],
  );

  useEffect(() => {
    const textarea = textAreaRef.current;
    if (!textarea) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (!open) {
        return;
      }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const step = event.key === 'ArrowDown' ? 1 : -1;
        setActive((i) => (i + step + options.length) % options.length);
      } else if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault();
        event.stopPropagation();
        choose(options[active] ?? options[0]);
      } else if (event.key === 'Escape') {
        event.preventDefault();
        dismissed.current = mention ? `${mention.start}:${mention.query}` : null;
        setMention(null);
      }
    };
    textarea.addEventListener('input', refresh);
    textarea.addEventListener('click', refresh);
    textarea.addEventListener('keyup', refresh);
    textarea.addEventListener('keydown', onKeyDown, true);
    return () => {
      textarea.removeEventListener('input', refresh);
      textarea.removeEventListener('click', refresh);
      textarea.removeEventListener('keyup', refresh);
      textarea.removeEventListener('keydown', onKeyDown, true);
    };
  }, [textAreaRef, refresh, open, options, active, choose, mention]);

  if (!open) {
    return null;
  }

  const peopleOptions = options.filter((o) => o.section === 'people');
  const personaOptions = options.filter((o) => o.section === 'personas');
  const optionIndex = (option: MentionOption) => options.findIndex((o) => o.key === option.key);

  const renderOption = (option: MentionOption, persona: boolean) => {
    const index = optionIndex(option);
    return (
      <button
        key={option.key}
        type="button"
        role="option"
        aria-selected={index === active}
        className={cn(
          'flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm',
          index === active ? 'bg-surface-hover' : 'hover:bg-surface-hover',
        )}
        onMouseDown={(event) => {
          event.preventDefault();
          choose(option);
        }}
      >
        {persona ? (
          <PersonaAvatar persona={{ name: option.name, avatar: null }} size="sm" />
        ) : (
          <MemberAvatar name={option.name} />
        )}
        <span className="text-text-primary truncate font-medium">@{option.name}</span>
      </button>
    );
  };

  return (
    <div
      role="listbox"
      aria-label={localize('com_social_mention_title')}
      data-testid="chat-mention-popover"
      className="border-border-light bg-surface-secondary absolute bottom-full left-0 z-50 mb-2 w-full max-w-xs overflow-hidden rounded-xl border p-1 shadow-lg"
    >
      {peopleOptions.length > 0 && (
        <div role="group" aria-label={localize('com_social_people_here')}>
          <div className="text-text-secondary px-2 py-1 text-xs font-semibold">
            {localize('com_social_people_here')}
          </div>
          {peopleOptions.map((option) => renderOption(option, false))}
        </div>
      )}
      {personaOptions.length > 0 && (
        <div role="group" aria-label={localize('com_ui_personas_here')}>
          <div className="text-text-secondary px-2 py-1 text-xs font-semibold">
            {localize('com_ui_personas_here')}
          </div>
          {personaOptions.map((option) => renderOption(option, true))}
        </div>
      )}
    </div>
  );
}
