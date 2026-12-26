import { useMemo } from 'react';
import { cn, useLocalize } from '@librechat/client';
import { FilePenLine, FilePlus2 } from 'lucide-react';
import type { TAttachment, PartMetadata, TSkillLearningStamp } from 'librechat-data-provider';
import type { CSSProperties } from 'react';
import type { TextEditPreview } from './DiffView';
import type { FileDiffEdit } from './FileDiff';
import DiffView, { diffPreviewText, parseUnifiedDiff, buildEditPreviewDiff } from './DiffView';
import { parseJsonField, parseJsonFieldOccurrences } from '../../core/parts/parseJsonField';
import { toolRowPhrase } from '../../core/parts/toolPhrases';
import { toolPanelSpacingClassName } from '../../react/parts/disclosure';
import useFollowScroll from '../../react/parts/useFollowScroll';
import { useToolCallIntent } from '../../react/parts/intent';
import FileDiff, { fileEditsFromParsed } from './FileDiff';
import { useDiffWorkspace } from './DiffWorkspace';
import { displayPath } from './diffHighlight';
import CodeWindowHeader from './CodeWindowHeader';
import useToolCallState from './useToolCallState';
import useLazyHighlight from './useLazyHighlight';
import { AttachmentGroup } from './Attachment';
import { langFromPath } from './ReadFileCall';
import SkillLearning from './SkillLearning';
import { TOOL_ROW_CLASSES } from './rows';
import ProgressText from './ProgressText';
import BareStatus from './BareStatus';

type FileAuthoringToolName = 'create_file' | 'edit_file';

type ToolCallArgs = string | Record<string, unknown> | undefined;

function hasDiff(output: string): boolean {
  return /\n@@\s/.test(output) || output.includes('\n--- ') || output.includes('\n+++ ');
}

function parseArgsObject(args: ToolCallArgs): Record<string, unknown> | undefined {
  if (typeof args === 'object' && args !== null) {
    return args;
  }
  if (typeof args !== 'string') {
    return undefined;
  }
  try {
    const parsed = JSON.parse(args);
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function textValue(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function coerceJsonValue(value: unknown): unknown {
  if (typeof value !== 'string') {
    return value;
  }
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

/** Structured edits for the args preview. Never formatted into diff text:
 *  `buildEditPreviewDiff` renders them directly, so no separator has to be
 *  invented and later told apart from real content. */
function buildEditArgsPreview(args: ToolCallArgs): TextEditPreview[] {
  const parsed = parseArgsObject(args);
  const edits = coerceJsonValue(parsed?.edits);
  if (Array.isArray(edits) && edits.length > 0) {
    return edits
      .map((edit): TextEditPreview | undefined => {
        const coercedEdit = coerceJsonValue(edit);
        if (typeof coercedEdit !== 'object' || coercedEdit === null || Array.isArray(coercedEdit)) {
          return undefined;
        }
        const entry = coercedEdit as Record<string, unknown>;
        const oldText = textValue(entry.old_text);
        const newText = textValue(entry.new_text);
        return oldText || newText ? { oldText, newText } : undefined;
      })
      .filter((edit): edit is TextEditPreview => !!edit);
  }

  if (parsed) {
    const oldText = textValue(parsed.old_text);
    const newText = textValue(parsed.new_text);
    return oldText || newText ? [{ oldText, newText }] : [];
  }

  /** Partial JSON during streaming: pair up field occurrences in document order, covering both single-replacement and batched `edits` args */
  const oldTexts = parseJsonFieldOccurrences(args, 'old_text');
  const newTexts = parseJsonFieldOccurrences(args, 'new_text');
  const editCount = Math.max(oldTexts.length, newTexts.length);
  return Array.from({ length: editCount }, (_, index) => ({
    oldText: oldTexts[index] ?? '',
    newText: newTexts[index] ?? '',
  })).filter((edit) => edit.oldText || edit.newText);
}

/** The host-authored summary a successful create or edit returns: one line led by the verb.
 *  Anything after it (a warning, a syntax-check result) is output the reader still needs. */
const SUCCESS_SUMMARY = /^(?:Created|Updated|Edited)\b[^\r\n]*$/;

export default function FileAuthoringCall({
  toolName,
  isSubmitting,
  runStepStatus,
  initialProgress = 0.1,
  args,
  output = '',
  attachments,
  hideAttachments = false,
  skillLearning,
  onExpand,
  edits,
  infoBody,
  label,
  target,
}: {
  toolName: FileAuthoringToolName;
  initialProgress: number;
  isSubmitting: boolean;
  runStepStatus?: PartMetadata['runStepStatus'];
  args?: string | Record<string, unknown>;
  output?: string;
  attachments?: TAttachment[];
  hideAttachments?: boolean;
  /** The server's stamp on an edit made under skill learning. */
  skillLearning?: TSkillLearningStamp;
  onExpand?: () => void;
  /** The call's structured per-file diff, when its part carries one. A remote edit and a native
   *  one arrive here the same way, which is the point: the card below is the same card. */
  edits?: FileDiffEdit[];
  /** The caller's own panel: above the diff cards when there are some, in their place otherwise. */
  infoBody?: React.ReactNode;
  /** The callee's own wording (`PartMetadata.label`), the row's fallback title. */
  label?: string;
  /** The file the call wrote (`PartMetadata.target`), when the arguments do not name it. */
  target?: string;
}): React.JSX.Element {
  const localize = useLocalize();
  const isCreate = toolName === 'create_file';
  /** `create_file` can overwrite an existing file (sandbox `overwrite: true`,
   *  or skill SKILL.md updates). The host-authored summary always opens with
   *  `Created`/`Updated`, so key the finished label off it for truthfulness. */
  const overwrote = isCreate && output.startsWith('Updated ');
  const filePath = useMemo(
    () => parseJsonField(args, 'path') || parseJsonField(args, 'file_path') || target?.trim() || '',
    [args, target],
  );
  const intent = useToolCallIntent(args);
  /** The part's own words, so a collapsed row has a title before any lookup answers. */
  const own = label?.trim() ?? '';
  const authoredContent = useMemo(() => parseJsonField(args, 'content'), [args]);
  const editArgs = useMemo(() => buildEditArgsPreview(args), [args]);
  const fileName = filePath.split('/').pop() || filePath || localize('com_ui_file').toLowerCase();
  const fileLang = useMemo(() => langFromPath(filePath), [filePath]);
  const outputIsDiff = hasDiff(output);
  /** A diff in the output supersedes the args preview: it carries the input
   *  with real file context. Only the output is ever PARSED; the args preview
   *  is built from structured edits, so it never round-trips through diff text
   *  where a separator could be confused with a real changed line. */
  const parsedDiff = useMemo(() => {
    if (outputIsDiff) {
      return parseUnifiedDiff(output);
    }
    return !isCreate && editArgs.length > 0 ? buildEditPreviewDiff(editArgs) : null;
  }, [outputIsDiff, output, isCreate, editArgs]);
  /** Plain text for the non-diff pane, and the copy payload either way. A diff
   *  in the output supersedes everything, including a create's authored
   *  content: `create_file` overwriting an existing file returns a summary plus
   *  a unified diff, and preferring the authored content there rendered that
   *  diff twice, once through `DiffView` and again verbatim as the raw output
   *  section. */
  const preview = useMemo(() => {
    if (outputIsDiff) {
      return output;
    }
    if (isCreate) {
      return authoredContent || output;
    }
    return parsedDiff ? diffPreviewText(parsedDiff) : output;
  }, [isCreate, authoredContent, outputIsDiff, output, parsedDiff]);
  const hasOutputSection = !!output && preview !== output;
  /** The diff to draw: the part's own structured edits first, then a diff the call returned, then
   *  the args preview. All three become one shape, so one card draws all of them. */
  const diffEdits = useMemo<FileDiffEdit[]>(() => {
    if (edits && edits.length > 0) {
      return edits;
    }
    if (parsedDiff) {
      return [fileEditsFromParsed(filePath || localize('com_ui_file'), parsedDiff)];
    }
    return [];
  }, [edits, parsedDiff, filePath, localize]);
  const diffFromOutput = outputIsDiff && !edits?.length;
  let previewLang = 'plaintext';
  if (isCreate && authoredContent && preview === authoredContent) {
    previewLang = fileLang;
  }

  const { showCode, toggleCode, expandStyle, expandRef, phase, bare, rowRef } = useToolCallState({
    initialProgress,
    isSubmitting,
    output,
    hasInput: !!filePath || !!preview || diffEdits.length > 0,
    /** An overwrite reads "Updated" on the row while the group header keeps the
     *  `create_file` name, so the row stays the only place that says it. */
    panelReady: (!!preview && !overwrote) || diffEdits.length > 0 || infoBody != null,
    keepLabelRow: intent != null || own !== '',
    /** An edit that says which lines it changed shows them, as the TUI does. */
    openByDefault: (edits?.length ?? 0) > 0,
    onExpand,
    runStepStatus,
  });

  const highlighted = useLazyHighlight(
    showCode && !parsedDiff && preview ? preview : undefined,
    previewLang,
  );
  const { ref: previewPaneRef, onScroll: onPreviewPaneScroll } = useFollowScroll<HTMLPreElement>(
    highlighted ?? preview,
    phase === 'running',
    showCode,
  );
  /** The row already says what happened, so a success summary is not repeated
   *  under the preview. Anything else, an error above all, stays visible. */
  const showOutputSection =
    hasOutputSection && (phase === 'failed' || !SUCCESS_SUMMARY.test(output.trimEnd()));
  const Icon = isCreate && !overwrote ? FilePlus2 : FilePenLine;
  let finishedKey:
    | 'com_ui_created_file'
    | 'com_ui_updated_file'
    | 'com_ui_edited_file'
    | 'com_ui_suggested_file' = 'com_ui_edited_file';
  const isSuggested = skillLearning?.verdict === 'suggested';
  if (isSuggested) {
    /** The skill is unchanged until its author approves, whichever tool proposed the text. */
    finishedKey = 'com_ui_suggested_file';
  } else if (isCreate) {
    finishedKey = overwrote ? 'com_ui_updated_file' : 'com_ui_created_file';
  }

  /** The sentence names files as the diff card headers do: relative to the session's worktree. */
  const workspace = useDiffWorkspace();
  const shownPath = displayPath(filePath, workspace).text;
  /** The counts the sentence carries: the part's own structured edits, else the drawn diff's. */
  let phraseEdits: { path: string; added?: number; removed?: number }[] = [{ path: shownPath }];
  if (edits && edits.length > 0) {
    phraseEdits = edits.map((edit) => ({
      path: displayPath(edit.path, workspace).text,
      added: edit.added,
      removed: edit.removed,
    }));
  } else if (parsedDiff) {
    phraseEdits = [{ path: shownPath, added: parsedDiff.additions, removed: parsedDiff.deletions }];
  }
  /** The call as a sentence from the one phrase table every row shares. An overwrite is an edit
   *  of a file that was already there, so it reads `Edited`; a new file reads `Wrote`; the diff's
   *  counts ride the edit as `(+12 -3)`. */
  const phrase = (running: boolean): string =>
    toolRowPhrase({
      name: overwrote ? 'edit_file' : toolName,
      // The sentence reads the path from args first, so a shortened path replaces it there.
      args: shownPath !== filePath ? { path: shownPath } : args,
      output,
      target: shownPath,
      label: isSuggested ? undefined : label,
      displayTitle: (isSuggested ? '' : own) || localize(finishedKey, { 0: fileName }),
      outcome: phase === 'failed' ? 'failed' : runStepStatus,
      running,
      cancelled: phase === 'cancelled',
      edits: phraseEdits,
      /** The agent's own words say what it set out to do, so they must not stand for a change
       *  that was only suggested. */
      modelPhrase: isSuggested ? undefined : (intent ?? undefined),
    });

  const finishedText =
    isSuggested && phase !== 'cancelled'
      ? localize(finishedKey, { 0: fileName })
      : phrase(false);

  return (
    <>
      <BareStatus phase={phase} active={bare} text={finishedText} />
      {!bare && (
        <div
          className={TOOL_ROW_CLASSES}
          ref={rowRef}
          data-testid="tool-call"
          title={shownPath !== filePath ? filePath : undefined}
        >
          <ProgressText
            phase={phase}
            onClick={toggleCode}
            inProgressText={phrase(true)}
            finishedText={finishedText}
            icon={
              <Icon
                className={cn(
                  'text-text-secondary size-4 shrink-0',
                  phase === 'running' && 'animate-pulse',
                )}
                aria-hidden="true"
              />
            }
            hasInput={!!filePath || !!preview}
            isExpanded={showCode}
          />
        </div>
      )}
      {skillLearning && phase !== 'failed' && phase !== 'cancelled' && (
        <SkillLearning stamp={skillLearning} />
      )}
      <div
        className="tool-call-expand"
        style={
          {
            '--tool-expand-rows': expandStyle.gridTemplateRows,
            '--tool-expand-opacity': expandStyle.opacity,
            '--tool-expand-transition': expandStyle.transition,
          } as CSSProperties
        }
      >
        <div className="min-h-0 overflow-hidden" ref={expandRef}>
          {diffEdits.length > 0 && (
            <div className={cn(toolPanelSpacingClassName, 'flex min-w-0 flex-col gap-2')}>
              {/* A caller's own panel (a remote edit's arguments) heads the cards it explains. */}
              {infoBody != null && (
                <div className="border-border-light bg-surface-secondary overflow-hidden rounded-lg border">
                  {infoBody}
                </div>
              )}
              {diffEdits.map((edit, index) => (
                <FileDiff
                  key={`${edit.path}-${index}`}
                  edit={edit}
                  /** A diff the call returned is copied as it came; a preview is rebuilt as git prints it. */
                  copyText={diffFromOutput ? output : undefined}
                />
              ))}
              {showOutputSection && (
                <pre
                  dir="ltr"
                  className={cn(
                    'border-border-inset bg-surface-secondary max-h-[18.75rem] overflow-auto rounded-lg border px-3 py-2 font-mono text-xs break-words whitespace-pre-wrap',
                    phase === 'failed' ? 'text-status-error' : 'text-text-secondary',
                  )}
                >
                  {output}
                </pre>
              )}
            </div>
          )}
          {diffEdits.length === 0 && (!!preview || infoBody != null) && (
            <div
              className={cn(
                toolPanelSpacingClassName,
                'border-border-light bg-surface-secondary overflow-hidden rounded-lg border',
              )}
            >
              {infoBody ?? (
                <>
                  <CodeWindowHeader
                    language={fileName}
                    label={filePath || undefined}
                    code={preview}
                    diffStats={
                      parsedDiff
                        ? { additions: parsedDiff.additions, deletions: parsedDiff.deletions }
                        : undefined
                    }
                  />
                  {parsedDiff ? (
                    <DiffView parsed={parsedDiff} />
                  ) : (
                    <pre
                      dir="ltr"
                      ref={previewPaneRef}
                      onScroll={onPreviewPaneScroll}
                      className="bg-surface-code-body max-h-[18.75rem] overflow-auto p-4 font-mono text-xs"
                    >
                      <code className={`hljs language-${previewLang} !whitespace-pre`}>
                        {highlighted ?? preview}
                      </code>
                    </pre>
                  )}
                  {showOutputSection && (
                    <pre
                      dir="ltr"
                      className={cn(
                        'border-border-inset max-h-[18.75rem] overflow-auto border-t px-3 py-2 font-mono text-xs break-words whitespace-pre-wrap',
                        phase === 'failed' ? 'text-status-error' : 'text-text-secondary',
                      )}
                    >
                      {output}
                    </pre>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      </div>
      {!hideAttachments && attachments && attachments.length > 0 && (
        <AttachmentGroup attachments={attachments} />
      )}
    </>
  );
}
