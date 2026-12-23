import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ContentTypes, SELECTION_EDIT_TOOL } from 'librechat-data-provider';
import type { TMessageContentParts } from 'librechat-data-provider';
import { reloadContentVersions } from './useContentVersions';
import { selectionKey } from './store';

const seen = new Set<string>();

/** The tool's report when an edit landed, or null. */
export function parseEditResult(output: string): { message: string; version: number } | null {
  try {
    const result = JSON.parse(output) as { ok?: boolean; message?: unknown; version?: unknown };
    if (
      result?.ok === true &&
      typeof result.message === 'string' &&
      typeof result.version === 'number'
    ) {
      return { message: result.message, version: result.version };
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Renders nothing. When a `selection_edit` call reports a new version, the selection is read
 * again first (the server re-anchored it), then the edited message's versions, so the card
 * moves to the new version with the selection already on it.
 */
export default function SelectionEditEcho({
  conversationId,
  output,
}: {
  conversationId?: string | null;
  output?: string | null;
}) {
  const queryClient = useQueryClient();
  useEffect(() => {
    const result = output ? parseEditResult(output) : null;
    if (!result || !conversationId) {
      return;
    }
    const key = `${conversationId}:${result.message}:${result.version}`;
    if (seen.has(key)) {
      return;
    }
    seen.add(key);
    (async () => {
      await queryClient.invalidateQueries(selectionKey(conversationId));
      await reloadContentVersions(queryClient, conversationId, result.message);
    })().catch(() => seen.delete(key));
  }, [conversationId, output, queryClient]);
  return null;
}

/** One echo per landed `selection_edit` call in a message, whether its tool rows are open or not. */
export function SelectionEditEchoes({
  content,
  conversationId,
}: {
  content?: (TMessageContentParts | undefined)[] | null;
  conversationId?: string | null;
}) {
  if (!conversationId || !Array.isArray(content)) {
    return null;
  }
  return (
    <>
      {content.map((part, i) => {
        if (part?.type !== ContentTypes.TOOL_CALL) {
          return null;
        }
        const call = part[ContentTypes.TOOL_CALL] as { name?: string; output?: unknown };
        if (call?.name !== SELECTION_EDIT_TOOL || typeof call.output !== 'string') {
          return null;
        }
        return <SelectionEditEcho key={i} output={call.output} conversationId={conversationId} />;
      })}
    </>
  );
}
