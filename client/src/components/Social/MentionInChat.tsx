import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Bot } from 'lucide-react';
import { ChatContext } from '@librechat/chat/react';
import {
  useContactsQuery,
  useAddConversationMemberMutation,
  useConversationMembersQuery,
  useConversationPersonasQuery,
} from 'librechat-data-provider/react-query';
import type { TPersona, TSocialContact, TSocialMember } from 'librechat-data-provider';
import { findMentionQuery, applyMention, matchMentions } from '~/components/Personas/mention';
import PersonaAvatar from '~/components/Personas/PersonaAvatar';
import { memberKey, memberName, partyName } from './utils';
import { repliesModeOf } from '~/hooks/Collab/settings';
import { useAuthContext, useLocalize } from '~/hooks';
import MemberAvatar from './MemberAvatar';
import { cn } from '~/utils';

type MentionOption = {
  key: string;
  name: string;
  username?: string;
  aliases?: string[];
  section: 'bot' | 'people' | 'personas' | 'invite';
  /** What the row shows when it is not simply `@name`. */
  label?: string;
  /** Set on an invite: the contact this mention brings into the chat. */
  userId?: string;
};

type Props = {
  conversationId: string | null | undefined;
  textAreaRef: React.RefObject<HTMLTextAreaElement | null>;
  /** Tests may pass the lists directly instead of mocking the queries. */
  members?: TSocialMember[];
  personas?: TPersona[];
  contacts?: TSocialContact[];
};

function setTextareaValue(textarea: HTMLTextAreaElement, value: string, caret: number) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
  setter?.call(textarea, value);
  textarea.setSelectionRange(caret, caret);
  textarea.dispatchEvent(new Event('input', { bubbles: true }));
  textarea.focus();
}

const NONE: never[] = [];
const NO_MEMBERS: TSocialMember[] = NONE;
const NO_PERSONAS: TPersona[] = NONE;
const NO_CONTACTS: TSocialContact[] = NONE;

/**
 * The unified `@` popup: the people in this chat (never the caller), its personas, and - while
 * the chat has nobody else in it - the caller's contacts under "Invite", picked as `@Name`.
 */
export default function MentionInChat({
  conversationId,
  textAreaRef,
  members,
  personas,
  contacts,
}: Props) {
  const localize = useLocalize();
  const { user } = useAuthContext();
  const conversation = useContext(ChatContext)?.conversation;
  const me = user?.id;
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
        .filter((m) => m.role !== 'persona' && !!m.userId && m.userId !== me)
        .map((m) => ({
          key: memberKey(m),
          name: memberName(m),
          username: m.username,
          userId: m.userId,
          section: 'people' as const,
        })),
    [memberList, me],
  );
  const chatPersonas = useMemo<MentionOption[]>(() => {
    if (personaList.length > 0) {
      return personaList.map((p) => ({
        key: `persona:${p.personaId}`,
        name: p.handle ?? p.name,
        aliases: p.aliases,
        section: 'personas' as const,
      }));
    }
    return memberList
      .filter((m) => m.role === 'persona')
      .map((m) => ({
        key: memberKey(m),
        name: memberName(m),
        section: 'personas' as const,
      }));
  }, [personaList, memberList]);

  /** Only the chat's owner invites; a chat nobody was invited to yet has no owner edge. */
  const owner = memberList.find((m) => m.role === 'owner');
  const canInvite = owner == null || owner.userId === me;
  /* Nobody else is here once the members of this chat are known - a new chat has none yet. */
  const membersKnown = members != null || !usable || fetchedMembers != null;
  const invitesContacts = canInvite && membersKnown && people.length === 0;
  const { data: fetchedContacts = NO_CONTACTS } = useContactsQuery({
    enabled: contacts == null && invitesContacts,
  });
  const inviteList = useMemo<MentionOption[]>(() => {
    if (!invitesContacts) {
      return [];
    }
    const here = new Set(memberList.map((m) => m.userId).filter(Boolean));
    return (contacts ?? fetchedContacts)
      .filter((c) => !here.has(c.userId) && c.userId !== me)
      .map((c) => ({
        key: `invite:${c.userId}`,
        name: partyName(c),
        username: c.username,
        userId: c.userId,
        section: 'invite' as const,
      }));
  }, [invitesContacts, contacts, fetchedContacts, memberList, me]);

  const [mention, setMention] = useState<{ start: number; query: string } | null>(null);
  const [active, setActive] = useState(0);
  const dismissed = useRef<string | null>(null);

  /** In a chat that answers only when mentioned, the bot is the first thing to pick. */
  const botOption = useMemo<MentionOption[]>(() => {
    if (repliesModeOf(conversation, memberList) !== 'mentions') {
      return [];
    }
    const modelLabel = conversation?.modelLabel ?? conversation?.model ?? '';
    return [
      {
        key: 'bot',
        name: 'Bot',
        label: modelLabel ? `Bot (${modelLabel})` : 'Bot',
        section: 'bot' as const,
      },
    ];
  }, [conversation, memberList]);

  const options = useMemo<MentionOption[]>(() => {
    if (!mention) {
      return [];
    }
    const query = mention.query.toLocaleLowerCase();
    const bot = botOption.filter((option) => {
      const label = (option.label ?? '').toLocaleLowerCase();
      return (
        label.includes(query) ||
        'bot'.includes(query) ||
        'бот'.includes(query) ||
        (query === '' && true)
      );
    });
    return [
      ...bot,
      ...matchMentions(people, mention.query),
      ...matchMentions(chatPersonas, mention.query),
      ...matchMentions(inviteList, mention.query),
    ];
  }, [mention, botOption, people, chatPersonas, inviteList]);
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

  /** Adding a contact to the chat the mention lands in: the same mutation as Add to chat. */
  const addMember = useAddConversationMemberMutation();
  const addMemberRef = useRef(addMember.mutate);
  addMemberRef.current = addMember.mutate;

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
      if (option.section === 'invite' && option.userId && usable && conversationId) {
        addMemberRef.current({ conversationId, userId: option.userId });
      }
    },
    [textAreaRef, mention, usable, conversationId],
  );

  /* Read each render: the composer mounts its field only once it has an endpoint, so the
     node can appear (or be replaced) after this popup did. */
  const textarea = textAreaRef.current;

  useEffect(() => {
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
    refresh();
    return () => {
      textarea.removeEventListener('input', refresh);
      textarea.removeEventListener('click', refresh);
      textarea.removeEventListener('keyup', refresh);
      textarea.removeEventListener('keydown', onKeyDown, true);
    };
  }, [textarea, refresh, open, options, active, choose, mention]);

  if (!open) {
    return null;
  }

  const optionIndex = (option: MentionOption) => options.findIndex((o) => o.key === option.key);

  const renderOption = (option: MentionOption) => {
    const index = optionIndex(option);
    const persona = option.section === 'personas';
    const bot = option.section === 'bot';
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
        /* Pointer down covers mouse and touch; preventing it keeps the caret in the composer. */
        onPointerDown={(event) => {
          event.preventDefault();
          choose(option);
        }}
      >
        {bot ? <Bot className="text-text-secondary size-4 shrink-0" aria-hidden="true" /> : null}
        {!bot && persona ? (
          <PersonaAvatar persona={{ name: option.name, avatar: null }} size="sm" />
        ) : null}
        {!bot && !persona ? <MemberAvatar name={option.name} /> : null}
        <span className="text-text-primary truncate font-medium">
          {option.label ?? `@${option.name}`}
        </span>
      </button>
    );
  };

  const sections = [
    { id: 'bot', title: '' },
    { id: 'people', title: localize('com_social_people_here') },
    { id: 'personas', title: localize('com_ui_personas_here') },
    { id: 'invite', title: localize('com_social_invite_people') },
  ]
    .map((section) => ({
      ...section,
      items: options.filter((o) => o.section === section.id),
    }))
    .filter((section) => section.items.length > 0);

  return (
    <div
      role="listbox"
      aria-label={localize('com_social_mention_title')}
      data-testid="chat-mention-popover"
      className="border-border-light bg-surface-secondary absolute bottom-full left-0 z-50 mb-2 w-full max-w-xs overflow-hidden rounded-xl border p-1 shadow-lg"
    >
      {sections.map((section) => (
        <div key={section.id} role="group" aria-label={section.title || undefined}>
          {section.title ? (
            <div className="text-text-secondary px-2 py-1 text-xs font-semibold">
              {section.title}
            </div>
          ) : null}
          {section.items.map(renderOption)}
        </div>
      ))}
    </div>
  );
}
