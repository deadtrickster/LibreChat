import { useMemo } from 'react';
import { FileText } from 'lucide-react';
import { parseJsonField, toolRowPhrase } from '@librechat/chat';
import { TOOL_ROW_CLASSES, BareStatus } from '@librechat/chat/components';
import { toolPanelSpacingClassName, useToolCallIntent } from '@librechat/chat/react';
import type { TAttachment, PartMetadata } from 'librechat-data-provider';
import type { CSSProperties } from 'react';
import { toolPanelSpacingClassName } from '../../react/parts/disclosure';
import { parseJsonField } from '../../core/parts/parseJsonField';
import { useToolCallIntent } from '../../react/parts/intent';
import CodeWindowHeader from './CodeWindowHeader';
import useToolCallState from './useToolCallState';
import useLazyHighlight from './useLazyHighlight';
import { AttachmentGroup } from './Attachment';
import { TOOL_ROW_CLASSES } from './rows';
import ProgressText from './ProgressText';
import BareStatus from './BareStatus';

const LANG_MAP: Record<string, string> = {
  py: 'python',
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  ts: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  tsx: 'typescript',
  jsx: 'javascript',
  rs: 'rust',
  go: 'go',
  rb: 'ruby',
  java: 'java',
  kt: 'kotlin',
  swift: 'swift',
  cs: 'csharp',
  php: 'php',
  lua: 'lua',
  r: 'r',
  sh: 'bash',
  bash: 'bash',
  zsh: 'bash',
  json: 'json',
  yaml: 'yaml',
  yml: 'yaml',
  toml: 'toml',
  md: 'markdown',
  sql: 'sql',
  css: 'css',
  scss: 'scss',
  less: 'less',
  html: 'html',
  xml: 'xml',
  c: 'c',
  cpp: 'cpp',
  h: 'c',
  hpp: 'cpp',
  scad: 'openscad',
};

const FILENAME_MAP: Record<string, string> = {
  makefile: 'makefile',
  dockerfile: 'dockerfile',
};

export function langFromPath(filePath: string): string {
  const name = filePath.split('/').pop()?.toLowerCase() ?? '';
  const byName = FILENAME_MAP[name];
  if (byName) {
    return byName;
  }
  const ext = name.includes('.') ? (name.split('.').pop() ?? '') : '';
  return LANG_MAP[ext] ?? 'plaintext';
}

export default function ReadFileCall({
  toolCallId,
  stepId,
  isSubmitting,
  runStepStatus,
  initialProgress = 0.1,
  args,
  output = '',
  attachments,
  hideAttachments = false,
  onExpand,
  infoBody,
  label,
  target,
}: {
  toolCallId?: string;
  stepId?: string;
  initialProgress: number;
  isSubmitting: boolean;
  runStepStatus?: PartMetadata['runStepStatus'];
  args?: string | Record<string, unknown>;
  output?: string;
  attachments?: TAttachment[];
  hideAttachments?: boolean;
  onExpand?: () => void;
  /** What the expanded panel holds, when the caller draws its own; absent uses the file's code. */
  infoBody?: React.ReactNode;
  /** The callee's own wording (`PartMetadata.label`), the row's fallback title. */
  label?: string;
  /** The file the call read (`PartMetadata.target`), when the arguments do not name it. */
  target?: string;
}) {
  const localize = useLocalize();
  const filePath = useMemo(
    () => parseJsonField(args, 'path') || parseJsonField(args, 'file_path') || target?.trim() || '',
    [args, target],
  );
  const intent = useToolCallIntent(args);
  /** The part's own words, so a collapsed row has a title before any lookup answers. */
  const own = label?.trim() ?? '';
  const fileName = filePath.split('/').pop() || filePath;
  const lang = useMemo(() => langFromPath(filePath), [filePath]);

  const { showCode, toggleCode, expandStyle, expandRef, phase, hasOutput, bare, rowRef } =
    useToolCallState({
      initialProgress,
      isSubmitting,
      output,
      hasInput: !!filePath,
      panelReady: output.length > 0 || infoBody != null,
      keepLabelRow: intent != null || own !== '',
      onExpand,
      runStepStatus,
    });

  const highlighted = useLazyHighlight(showCode && hasOutput ? output : undefined, lang);

  /** The call as a sentence from the one phrase table every row shares: present tense while it
   *  runs, past once it settled, "Couldn't …" when it failed or was stopped. */
  const phrase = (running: boolean): string =>
    toolRowPhrase({
      name: 'read_file',
      args,
      output,
      target: filePath,
      label,
      displayTitle: own || localize('com_ui_tool_name_read_file'),
      outcome: phase === 'failed' ? 'failed' : runStepStatus,
      running,
      cancelled: phase === 'cancelled',
      modelPhrase: intent ?? undefined,
    });

  const finishedText = phrase(false);

  return (
    <>
      <BareStatus phase={phase} active={bare} text={finishedText} />
      {!bare && (
        <div
          className={TOOL_ROW_CLASSES}
          ref={rowRef}
          data-testid="tool-call"
          data-task-tool-call={toolCallId}
          data-task-step={stepId}
        >
          <ProgressText
            phase={phase}
            onClick={toggleCode}
            inProgressText={phrase(true)}
            finishedText={finishedText}
            icon={
              <FileText
                className={cn(
                  'text-text-secondary size-4 shrink-0',
                  phase === 'running' && 'animate-pulse',
                )}
                aria-hidden="true"
              />
            }
            hasInput={!!filePath || hasOutput}
            isExpanded={showCode}
          />
        </div>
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
          {(hasOutput || infoBody != null) && (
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
                    code={output}
                  />
                  <pre
                    dir="ltr"
                    className="bg-surface-code-body max-h-[18.75rem] overflow-auto p-4 font-mono text-xs"
                  >
                    <code className={`hljs language-${lang} !whitespace-pre`}>
                      {highlighted ?? output}
                    </code>
                  </pre>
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
