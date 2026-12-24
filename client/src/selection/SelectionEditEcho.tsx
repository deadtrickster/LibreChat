import { useEffect, useMemo } from 'react';
import { useSetAtom } from 'jotai';
import { useQueryClient } from '@tanstack/react-query';
import { ContentTypes, SELECTION_EDIT_TOOL } from 'librechat-data-provider';
import type { TMessageContentParts } from 'librechat-data-provider';
import { cadEchoFamily } from './cadEcho';
import type { CadEditEcho } from './cadEcho';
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

export interface CadEditReport {
  modelId: string;
  version: number;
  from: number;
  changed: string[];
  also: string[];
  opNotMet: CadEditEcho['opNotMet'];
}

/** A landed CAD edit's report: no message sits behind it, only cad-mcp's version and the fates. */
export function parseCadEditResult(output: string): CadEditReport | null {
  try {
    const result = JSON.parse(output) as Record<string, unknown>;
    if (result?.ok !== true || result?.type !== 'cad') {
      return null;
    }
    const match = /^cad:c:(.+)$/.exec(String(result.target ?? ''));
    if (!match || typeof result.version !== 'number' || !Number.isInteger(result.version)) {
      return null;
    }
    const version = result.version;
    const from =
      typeof result.from === 'number'
        ? result.from
        : typeof result.base_version === 'number'
          ? result.base_version
          : Math.max(1, version - 1);
    const changed = Array.isArray(result.changed)
      ? result.changed.filter((one): one is string => typeof one === 'string')
      : [];
    const also = Array.isArray(result.also_changed) ? result.also_changed.map(String) : [];
    const opNotMet =
      result.op_not_met && typeof result.op_not_met === 'object'
        ? (result.op_not_met as CadEditEcho['opNotMet'])
        : null;
    return { modelId: match[1], version, from, changed, also, opNotMet };
  } catch {
    return null;
  }
}

/** Hands the card what a CAD edit changed, once per edit. */
function CadEditEchoEffect({
  cad,
  conversationId,
}: {
  cad: CadEditReport;
  conversationId: string;
}) {
  const queryClient = useQueryClient();
  const setEcho = useSetAtom(cadEchoFamily(cad.modelId));
  useEffect(() => {
    const key = `${conversationId}:cad:${cad.modelId}:${cad.version}`;
    if (seen.has(key)) {
      return;
    }
    seen.add(key);
    setEcho({
      version: cad.version,
      from: cad.from,
      changed: cad.changed,
      also: cad.also,
      opNotMet: cad.opNotMet,
    });
    void (async () => {
      await queryClient.invalidateQueries(selectionKey(conversationId));
      await queryClient.invalidateQueries(['cadHistory', cad.modelId]);
    })().catch(() => seen.delete(key));
  }, [cad, conversationId, queryClient, setEcho]);
  return null;
}

/**
 * Renders nothing. When a `selection_edit` call reports a new version, the selection is read
 * again first (the server re-anchored it), then the edited message's versions, so the card
 * moves to the new version with the selection already on it. A CAD edit has no message behind it:
 * it reloads the model's history and hands the card the changed paths and `also changed` note.
 */
export default function SelectionEditEcho({
  conversationId,
  output,
}: {
  conversationId?: string | null;
  output?: string | null;
}) {
  const queryClient = useQueryClient();
  const cad = useMemo(
    () => (output && conversationId ? parseCadEditResult(output) : null),
    [output, conversationId],
  );
  const result = useMemo(() => (output && !cad ? parseEditResult(output) : null), [output, cad]);
  useEffect(() => {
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
  }, [conversationId, result, queryClient]);
  if (cad && conversationId) {
    return <CadEditEchoEffect cad={cad} conversationId={conversationId} />;
  }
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
