import React, { useContext, useMemo } from 'react';
import { shows, toolOutputFormat } from '@librechat/chat';
import { ChatContext, useMessageContext } from '@librechat/chat/react';
import type {
  Agents,
  PartMetadata,
  ToolEditDiff,
  TMessageContentParts,
} from 'librechat-data-provider';
import type { LetibotFileDiffContract, LetibotToolContract } from 'librechat-data-provider';
import ToolPayload from './ToolPayload';
import FileDiff, { fileEditsFromPart } from '~/components/Chat/Messages/Content/Parts/FileDiff';
import { useVerbosityOf } from '~/store/verbosity';

/**
 * What a remote session's tool call carries beyond a native one: the panel that reads the whole
 * call through the fork's route, and the diff of an edit no file row draws. The row is native.
 */

/** The structured diff in the contract's snake_case wire shape, for the payload panel. */
export function letibotFileDiff(edit: ToolEditDiff): LetibotFileDiffContract {
  return {
    path: edit.path,
    created: edit.created,
    added: edit.added,
    removed: edit.removed,
    truncated: edit.truncated,
    note: edit.note,
    hunks: edit.hunks.map((hunk) => ({
      old_start: hunk.oldStart,
      old_lines: hunk.oldLines,
      new_start: hunk.newStart,
      new_lines: hunk.newLines,
      lines: hunk.lines.map((line) => ({
        op: line.op,
        old: line.old,
        new: line.new,
        text: line.text,
      })),
    })),
  };
}

/**
 * The call's arguments as the row draws them. A part that holds `{}` as text has no arguments, as
 * the read path's empty object says; any other text stays as the session sent it, the way a native
 * call's own argument text is drawn.
 */
function argsOf(args: unknown): Record<string, unknown> | string {
  if (typeof args !== 'string') {
    return args != null && typeof args === 'object' ? (args as Record<string, unknown>) : {};
  }
  if (args.trim() === '') {
    return {};
  }
  try {
    const parsed: unknown = JSON.parse(args);
    const empty =
      parsed != null &&
      typeof parsed === 'object' &&
      !Array.isArray(parsed) &&
      Object.keys(parsed).length === 0;
    return empty ? {} : args;
  } catch {
    return args;
  }
}

/** What a text weighs on the wire, for a part that kept the text but not its count. */
function utf8Bytes(text: string): number {
  return new TextEncoder().encode(text).length;
}

/**
 * The mapped tool part as the payload panel's contract. The part carries the call's real args and
 * output, the fence's bounds and the whole-call ref, so nothing here re-reads the fence text.
 */
export function letibotToolContract(
  toolCall: Agents.ToolCall & PartMetadata,
  rawName: string,
): LetibotToolContract {
  const outcome = toolCall.outcome ?? 'ok';
  const output = typeof toolCall.output === 'string' ? toolCall.output : '';
  const args = toolCall.argsTruncated === true ? (toolCall.args ?? '') : argsOf(toolCall.args);
  /* The part carries a count only when the fence sent one, or only for a cut half: the text
     it kept is then the whole value, so its own size is the size. */
  const argsText = typeof args === 'string' ? args : JSON.stringify(args);
  return {
    version: 2,
    id: toolCall.id ?? '',
    name: rawName,
    label: toolCall.label ?? '',
    target: toolCall.target ?? '',
    outcome,
    summary: toolCall.summary ?? '',
    output,
    args,
    args_bytes: toolCall.argsLength ?? (argsText === '{}' ? 0 : utf8Bytes(argsText)),
    args_truncated: toolCall.argsTruncated === true,
    output_bytes: toolCall.bytes || toolCall.outputLength || utf8Bytes(output),
    output_truncated: toolCall.outputTruncated === true,
    spill: toolCall.payloadRef ?? null,
    edits: (toolCall.edits ?? []).map(letibotFileDiff),
  };
}

/** The whole-call panel of a remote tool part, reading its endpoint from the chat it sits in. */
export function LetibotToolPayload({
  toolCall,
}: {
  toolCall: Agents.ToolCall & PartMetadata;
}): React.ReactElement | null {
  const chat = useContext(ChatContext);
  const endpoint =
    typeof chat?.conversation?.endpoint === 'string' ? chat.conversation.endpoint : '';
  const model = typeof chat?.conversation?.model === 'string' ? chat.conversation.model : '';
  const tool = useMemo(
    () => letibotToolContract(toolCall, toolCall.rawName ?? toolCall.name ?? ''),
    [toolCall],
  );
  return <ToolPayload tool={tool} endpoint={endpoint} model={model} />;
}

/** The diff cards a remote call's structured edits draw under its native row; text after them
 *  adds its own margin to `mb-2`, as after a tool run. */
export function LetibotDiffCards({ edits }: { edits?: ToolEditDiff[] }): React.ReactElement | null {
  const cards = fileEditsFromPart({ edits });
  if (cards.length === 0) {
    return null;
  }
  return (
    <div data-testid="letibot-tool-diffs" data-card="" className="mb-2 flex min-w-0 flex-col gap-2">
      {cards.map((edit, index) => (
        <FileDiff key={`${edit.path}-${index}`} edit={edit} />
      ))}
    </div>
  );
}

/** The file rows draw a call's edits themselves; any other row gets them underneath. */
const DRAWS_OWN_EDITS = new Set(['create_file', 'edit_file']);

/** The call part's card plus the remote-only extras a native row has no place for yet. */
export function WithLetibotExtras({
  toolCall,
  children,
}: {
  toolCall: Agents.ToolCall & PartMetadata;
  children: React.ReactNode;
}) {
  const visibility = useVerbosityOf(useMessageContext().conversationId);
  const edits = toolCall.edits;
  if (edits == null || edits.length === 0 || DRAWS_OWN_EDITS.has(toolCall.name ?? '')) {
    return <>{children}</>;
  }
  /* Edits shown and tools not (read-edits): the edit is its diff, as the TUI draws it. A call
     waiting on approval keeps its row, which carries the approval. */
  const waiting = toolCall.approval != null && (toolCall.output?.length ?? 0) === 0;
  if (!shows(visibility, 'tools') && !waiting) {
    return <LetibotDiffCards edits={edits} />;
  }
  return (
    <>
      {children}
      <LetibotDiffCards edits={edits} />
    </>
  );
}

/** True when a part came from a remote session's fence: its raw name is kept beside the bridge. */
export function isLetibotToolPart(part: TMessageContentParts): boolean {
  if (part == null || part.type !== 'tool_call') {
    return false;
  }
  const toolCall = (part as { tool_call?: { rawName?: unknown } }).tool_call;
  return typeof toolCall?.rawName === 'string' && toolCall.rawName.length > 0;
}

/**
 * Whether a mapped tool part draws the whole-call panel in place of the row's own body: the session
 * sent arguments, or an output the row cannot draw better. A whole markdown document keeps the
 * row's rendered panel; a cut one still needs the panel's Load full.
 */
export function hasLetibotPanel(toolCall: Agents.ToolCall & PartMetadata): boolean {
  if (toolCall.rawName == null) {
    return false;
  }
  const args = toolCall.args;
  const argsShown =
    typeof args === 'string' ? args.length > 0 : args != null && Object.keys(args).length > 0;
  if (argsShown) {
    return true;
  }
  if ((toolCall.edits ?? []).length > 0) {
    return false;
  }
  if (toolCall.outputTruncated === true) {
    return true;
  }
  const output = typeof toolCall.output === 'string' ? toolCall.output : '';
  const isDocument =
    toolOutputFormat({
      name: toolCall.rawName,
      input: JSON.stringify({ target: toolCall.target ?? '' }),
    }) === 'markdown';
  return !isDocument && output.length > 0;
}
