import { Constants } from 'librechat-data-provider';
import type {
  TCollabReplies,
  TCollabSelection,
  TCollabSettings,
  TCollabSettingsPatch,
  TConversation,
  TSocialMember,
} from 'librechat-data-provider';

/** Fields a shared chat keeps in step with the owner's document, like the server's list. */
export const SETTING_FIELDS = [
  'endpoint',
  'endpointType',
  'model',
  'modelLabel',
  'agent_id',
  'assistant_id',
  'spec',
  'iconURL',
  'promptPrefix',
] as const;

type SettingField = (typeof SETTING_FIELDS)[number];

export function selectionOfConversation(
  conversation?: Partial<TConversation> | null,
): TCollabSelection {
  const selection: Record<string, unknown> = {};
  for (const field of SETTING_FIELDS) {
    const value = conversation?.[field as keyof TConversation];
    if (value !== undefined) {
      selection[field] = value;
    }
  }
  return selection as TCollabSelection;
}

const same = (a: unknown, b: unknown) => (a ?? null) === (b ?? null);

/** The selection fields that differ between two conversation copies. */
export function selectionChanges(
  before: TCollabSelection,
  after: TCollabSelection,
): TCollabSelection {
  const patch: Record<string, unknown> = {};
  for (const field of SETTING_FIELDS) {
    const next = after[field] ?? null;
    if (!same(before[field], next)) {
      patch[field] = next;
    }
  }
  return patch as TCollabSelection;
}

/** People in the chat: a persona is a member too, but it is not a person. */
export function humanMemberCount(members?: TSocialMember[] | null): number {
  return (members ?? []).filter(
    (m) => m && m.role !== 'persona' && (m.role === 'owner' || m.role === 'member'),
  ).length;
}

/**
 * Who the AI answers in this chat: `mentions` once a second person is here, until someone
 * chooses otherwise. An unshared chat keeps `always`.
 */
export function repliesModeOf(
  conversation?: Partial<TConversation> | null,
  members?: TSocialMember[] | null,
): TCollabReplies {
  const shared = !!conversation?.collabOwner || humanMemberCount(members) >= 2;
  if (!shared) {
    return 'always';
  }
  if (conversation?.collabReplies === 'mentions' || conversation?.collabReplies === 'always') {
    return conversation.collabReplies;
  }
  return humanMemberCount(members) >= 2 ? 'mentions' : 'always';
}

/** The conversation fields a shared settings answer writes back. */
export function settingsFields(settings: TCollabSettings): Partial<TConversation> {
  const fields: Record<string, unknown> = { collabReplies: settings.replies };
  const selection = settings.selection;
  /* An answer with no selection says nothing about the model: it was built from a document read
   * without those fields. Naming them anyway would clear the page's own endpoint, which is the
   * only reason the composer renders a text box at all.
   */
  if (selection == null || Object.keys(selection).length === 0) {
    return fields as Partial<TConversation>;
  }
  for (const field of SETTING_FIELDS) {
    const value = selection[field as keyof TCollabSelection];
    /* A field the chat no longer carries is cleared here too: the answer names what the
     * selection is, not only what it added.
     */
    fields[field] = value ?? undefined;
  }
  return fields as Partial<TConversation>;
}

/** The patch a settings change sends for the fields that changed. */
export function settingsPatchOf(
  before: TCollabSelection,
  after: TCollabSelection,
  extra: Partial<TCollabSettingsPatch> = {},
): TCollabSettingsPatch | null {
  const changed = selectionChanges(before, after);
  const patch: TCollabSettingsPatch = { ...changed, ...extra };
  if (Object.keys(patch).length === 0) {
    return null;
  }
  /* Only a change of model is news. A saved turn rewrites `agent_id` on a custom endpoint's
   * conversation (its ephemeral agent id); sent back, every page would echo a second switch. */
  const switched = selectionIdentity(before) !== selectionIdentity(after);
  if (!switched && isBookkeepingOnly(changed) && Object.keys(extra).length === 0) {
    return null;
  }
  const label = after.modelLabel ?? after.model;
  if (switched && typeof label === 'string' && label) {
    patch.modelName = label;
  }
  return patch;
}

/** Ids that name a model only where the endpoint is `agents` or `assistants`. */
const BOOKKEEPING_FIELDS = new Set<string>(['agent_id', 'assistant_id']);

const isBookkeepingOnly = (changed: TCollabSelection): boolean => {
  const fields = Object.keys(changed);
  return fields.length > 0 && fields.every((field) => BOOKKEEPING_FIELDS.has(field));
};

/**
 * What model a selection names, without the ids that only bookkeep it: the server's own rule.
 * On the agents endpoint an agent is the model; anywhere else `agent_id` is whatever the last
 * saved turn left there, so the endpoint and the model name it, and a spec further names a variant.
 */
export function selectionIdentity(selection?: Partial<TCollabSelection> | null): string {
  const s = selection ?? {};
  if (s.endpoint === 'agents' && s.agent_id) {
    return `agent:${s.agent_id}`;
  }
  if (s.assistant_id) {
    return `assistant:${s.assistant_id}:${s.model ?? ''}`;
  }
  const variant = s.spec && s.spec !== s.model ? `:${s.spec}` : '';
  return `${s.endpointType ?? s.endpoint ?? ''}:${s.endpoint ?? ''}:${s.model ?? ''}${variant}`;
}

export const isRoutedConversation = (conversationId?: string | null): boolean =>
  !!conversationId && conversationId !== Constants.NEW_CONVO;

type SettingFieldKey = SettingField | 'spec' | 'modelLabel' | 'promptPrefix';

export const conversationSettingFields = (
  fields: Partial<TConversation>,
): Partial<TConversation> => {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(fields)) {
    if ((SETTING_FIELDS as readonly string[]).includes(key) || key === 'collabReplies') {
      out[key] = value;
    }
  }
  return out as Partial<TConversation>;
};

export type { SettingFieldKey };
