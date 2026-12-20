import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  usePersonasEnabledQuery,
  useConversationPersonasQuery,
} from 'librechat-data-provider/react-query';
import type { TPersona } from 'librechat-data-provider';
import { findMentionQuery, applyMention, matchPersonas } from './mention';
import PersonaAvatar from './PersonaAvatar';
import { useLocalize } from '~/hooks';
import { cn } from '~/utils';

type Props = {
  conversationId: string | null | undefined;
  textAreaRef: React.RefObject<HTMLTextAreaElement | null>;
  /** Tests pass the list directly; the app reads the conversation's personas. */
  personas?: TPersona[];
};

function setTextareaValue(textarea: HTMLTextAreaElement, value: string, caret: number) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
  setter?.call(textarea, value);
  textarea.setSelectionRange(caret, caret);
  textarea.dispatchEvent(new Event('input', { bubbles: true }));
  textarea.focus();
}

/** `@name` autocomplete for the personas of the open conversation. */
export default function PersonaMentionPopover({ conversationId, textAreaRef, personas }: Props) {
  const localize = useLocalize();
  const { data: feature } = usePersonasEnabledQuery({ enabled: !personas });
  const { data } = useConversationPersonasQuery(conversationId, {
    enabled: !personas && feature?.enabled === true && !!conversationId && conversationId !== 'new',
  });
  const list = useMemo(() => personas ?? data ?? [], [personas, data]);
  const [mention, setMention] = useState<{ start: number; query: string } | null>(null);
  const [active, setActive] = useState(0);
  const dismissed = useRef<string | null>(null);

  const options = useMemo(
    () => (mention ? matchPersonas(list, mention.query).slice(0, 8) : []),
    [list, mention],
  );
  const open = options.length > 0;

  const refresh = useCallback(() => {
    const textarea = textAreaRef.current;
    if (!textarea || list.length === 0) {
      setMention(null);
      return;
    }
    const found = findMentionQuery(textarea.value, textarea.selectionStart ?? 0);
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
  }, [textAreaRef, list.length]);

  const choose = useCallback(
    (persona: TPersona) => {
      const textarea = textAreaRef.current;
      if (!textarea || !mention) {
        return;
      }
      const caret = textarea.selectionStart ?? textarea.value.length;
      const next = applyMention(
        textarea.value,
        mention.start,
        caret,
        persona.handle ?? persona.name,
      );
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
  return (
    <div
      role="listbox"
      aria-label={localize('com_ui_personas')}
      data-testid="persona-mention-popover"
      className="border-border-light bg-surface-secondary absolute bottom-full left-0 z-50 mb-2 w-full max-w-xs overflow-hidden rounded-xl border p-1 shadow-lg"
    >
      {options.map((persona, index) => (
        <button
          key={persona.personaId}
          type="button"
          role="option"
          aria-selected={index === active}
          className={cn(
            'flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm',
            index === active ? 'bg-surface-hover' : 'hover:bg-surface-hover',
          )}
          onMouseDown={(event) => {
            event.preventDefault();
            choose(persona);
          }}
        >
          <PersonaAvatar persona={persona} size="sm" />
          <span className="text-text-primary truncate font-medium">@{persona.name}</span>
          <span className="text-text-secondary ml-auto truncate text-xs">
            {persona.model ?? persona.endpoint}
          </span>
        </button>
      ))}
    </div>
  );
}
