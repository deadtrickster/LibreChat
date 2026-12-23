/**
 * Native (non-remote) chats' open cards: a run paused on an `ask_user_question` or a tool approval
 * is the same card as a remote fence, so it counts in the same open-card summary, raises the same
 * island and pushes the same notification.
 */
import { cardFromPendingAction } from 'librechat-data-provider';
import type { Agents, CardPayload } from 'librechat-data-provider';
import type { LetibotOpenCards, LetibotOpenConversation } from './cards';

/** The part of a generation job the open-card summary reads. A job facade nests both under
 * `metadata`; plain store rows keep them at the top level, so both are accepted. */
export type NativePendingJob = {
  streamId: string;
  conversationId?: string;
  status?: string;
  pendingAction?: Agents.PendingAction | null;
  metadata?: {
    conversationId?: string;
    pendingAction?: Agents.PendingAction | null;
  };
};

/** One paused native conversation, as the summary lists it. */
export type NativeOpenCardRow = {
  conversationId: string;
  actionId: string;
  title?: string;
  model?: string;
};

/** What the summary needs of the generation store: the user's active ids, then each job. */
export type NativeJobReader = {
  getActiveJobIdsForUser(userId: string, tenantId?: string): Promise<string[]>;
  getJob(streamId: string): Promise<NativePendingJob | undefined>;
};

/** The card a pending action waits on, or null when the dock would not draw one. */
export function pendingCardOfAction(
  pendingAction: Agents.PendingAction | null | undefined,
): CardPayload | null {
  if (pendingAction == null) {
    return null;
  }
  return cardFromPendingAction(pendingAction);
}

/** The pause a job waiting on a person holds, wherever the store or its facade keeps it. */
function jobPendingAction(job: NativePendingJob): Agents.PendingAction | null {
  return job.metadata?.pendingAction ?? job.pendingAction ?? null;
}

/** The card a paused job waits on, or null when its pause is not a card the dock can show. */
export function pendingCardOfJob(job: NativePendingJob | null | undefined): CardPayload | null {
  if (job == null || job.status !== 'requires_action') {
    return null;
  }
  return pendingCardOfAction(jobPendingAction(job));
}

/** The words a native card notification and summary show when the card has no title. */
export function nativeCardTitle(card: CardPayload): string {
  const title = card.title.trim();
  if (title !== '') {
    return title;
  }
  if (card.kind === 'permission') {
    return 'Needs permission';
  }
  if (card.kind === 'value') {
    return 'Needs a value';
  }
  return 'Asks a question';
}

/** Every native conversation of the user paused on a card: one row per conversation. */
export async function listNativeOpenCards(
  jobs: NativeJobReader,
  { userId, tenantId }: { userId: string; tenantId?: string },
): Promise<NativeOpenCardRow[]> {
  if (!userId) {
    return [];
  }
  const ids = await jobs.getActiveJobIdsForUser(userId, tenantId).catch(() => [] as string[]);
  const loaded = await Promise.all(
    ids.map(async (streamId) => ({
      streamId,
      job: await jobs.getJob(streamId).catch(() => undefined),
    })),
  );
  const rows: NativeOpenCardRow[] = [];
  const seen = new Set<string>();
  for (const { streamId, job } of loaded) {
    const card = pendingCardOfJob(job);
    if (job == null || card == null) {
      continue;
    }
    const actionId = String(jobPendingAction(job)?.actionId ?? '').trim();
    const conversationId = String(
      job.metadata?.conversationId ?? job.conversationId ?? streamId ?? '',
    ).trim();
    if (actionId === '' || conversationId === '' || seen.has(conversationId)) {
      continue;
    }
    seen.add(conversationId);
    rows.push({ conversationId, actionId });
  }
  return rows;
}

/**
 * The open-card summary with native paused conversations merged in. A conversation head-api
 * already counts keeps its own row; a native card adds one more waiting request to it.
 */
export function mergeNativeOpenCards(
  summary: LetibotOpenCards,
  native: NativeOpenCardRow[],
): LetibotOpenCards {
  if (native.length === 0) {
    return summary;
  }
  const actionIdsByConversation = new Map<string, string[]>();
  const rowByConversation = new Map<string, NativeOpenCardRow>();
  for (const row of native) {
    const id = row.conversationId.trim();
    const actionId = row.actionId.trim();
    if (id === '' || actionId === '') {
      continue;
    }
    const list = actionIdsByConversation.get(id) ?? [];
    if (!list.includes(actionId)) {
      list.push(actionId);
    }
    actionIdsByConversation.set(id, list);
    if (!rowByConversation.has(id)) {
      rowByConversation.set(id, row);
    }
  }
  const conversations: LetibotOpenConversation[] = summary.conversations.map((entry) => ({
    ...entry,
    req_ids: [...entry.req_ids],
  }));
  for (const [conversationId, actionIds] of actionIdsByConversation) {
    const existing = conversations.find((entry) => entry.conversationId === conversationId);
    if (existing != null) {
      for (const actionId of actionIds) {
        if (!existing.req_ids.includes(actionId)) {
          existing.req_ids.push(actionId);
        }
      }
      existing.count = existing.req_ids.length;
      continue;
    }
    const row = rowByConversation.get(conversationId);
    const model = (row?.model ?? '').trim();
    conversations.push({
      conversationId,
      title: (row?.title ?? '').trim() || model || conversationId,
      model,
      count: actionIds.length,
      req_ids: actionIds,
    });
  }
  conversations.sort((a, b) => a.title.localeCompare(b.title));
  return {
    total: conversations.reduce((sum, row) => sum + row.count, 0),
    conversations,
  };
}
