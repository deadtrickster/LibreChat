import { useRef, useState, useMemo, lazy, Suspense, useCallback, useLayoutEffect } from 'react';
import copy from 'copy-to-clipboard';
import { Code2, Eye } from 'lucide-react';
import { Button } from '@librechat/client';
import { useToolContentPending } from '@librechat/chat/react';
import { PANE_COPY_REVEAL, CopyButton } from '@librechat/chat/components';
import { isError, extractText, isStructuredText, hasRenderableOutput } from '@librechat/chat';
import type { UIEvent } from 'react';
import type { OutputVariant } from '../../core/parts/output';
import {
  isError,
  extractText,
  isStructuredText,
  hasRenderableOutput,
} from '../../core/parts/output';
import { useToolContentPending } from '../../react/parts/disclosure';
import { NAV_CLEARANCE, PANE_COPY_REVEAL } from './rows';
import CopyButton from './CopyButton';

/** The markdown renderer carries KaTeX, highlight.js and mermaid, and the build keeps it off the
 *  boot path: a tool panel loads it the first time a document is actually drawn. */
const Markdown = lazy(() => import('../Markdown'));

export interface OutputSegment {
  text: string;
  className?: string;
}

export interface OutputRendererProps {
  text: string;
  copyText?: string;
  /** Forces error styling when the caller detected a failure the text itself does not mark. */
  error?: boolean;
  /** `terminal` renders command output: monospace and verbatim (no JSON reformatting). `data`
   *  renders all of what somebody else's tool returned. */
  variant?: OutputVariant;
  /** Terminal output split into styled runs whose texts join to `text` (for example stdout,
   *  stderr and an exit trailer). Rendered in place of the plain text. */
  segments?: OutputSegment[];
  /** `markdown` draws the output as a document through the app's own markdown renderer, with a
   *  switch to its raw source. Plain output stays verbatim. */
  format?: 'plain' | 'markdown';
}

export default function OutputRenderer({
  text,
  copyText,
  error: forceError = false,
  variant = 'default',
  segments,
  format = 'plain',
}: OutputRendererProps) {
  const localize = useLocalize();
  const terminal = variant === 'terminal';
  const extracted = useMemo(() => extractText(text, variant), [text, variant]);
  const { text: displayText, rawError, isJson } = extracted;
  const error = extracted.error || forceError;
  const [showErrorDetails, setShowErrorDetails] = useState(false);
  const [isCopied, setIsCopied] = useState(false);
  /** A document opens rendered; the switch shows the markdown bytes it was drawn from. */
  const [showRaw, setShowRaw] = useState(false);
  const outputRef = useRef<HTMLPreElement>(null);
  /** Whether the reader is at the bottom of the box; scrolling up stops the follow. */
  const followRef = useRef(true);

  /* Terminal output opens on its last lines, where failures, stack traces and the
     exit trailer land, and keeps following new output until the reader scrolls up. */
  useLayoutEffect(() => {
    const node = outputRef.current;
    if (terminal && node != null && followRef.current) {
      node.scrollTop = node.scrollHeight;
    }
  }, [terminal, displayText, segments]);

  const handleOutputScroll = useCallback((event: UIEvent<HTMLPreElement>) => {
    const node = event.currentTarget;
    followRef.current = node.scrollHeight - node.scrollTop - node.clientHeight <= 8;
  }, []);

  const contentPending = useToolContentPending();
  const handleCopy = useCallback(() => {
    if (contentPending) {
      return;
    }
    setIsCopied(true);
    copy(copyText ?? displayText, { format: 'text/plain' });
    setTimeout(() => setIsCopied(false), 3000);
  }, [contentPending, copyText, displayText]);

  if (!displayText) {
    return null;
  }

  /** A failure and raw JSON are read as they are: the formatted view is only for a document. */
  const document = format === 'markdown' && !terminal && !error && !isJson;
  const structured = !isJson && (terminal || document || isStructuredText(displayText));
  const styled = terminal && segments != null && !error;
  const rendered = document && !showRaw;

  return (
    <div className={NAV_CLEARANCE.pad}>
      <div className="group/copy relative">
        {rendered ? (
          <div
            data-testid="tool-output-markdown"
            className="markdown markdown-pane prose message-content light text-text-primary max-h-[18.75rem] w-full max-w-full overflow-auto pe-6 break-words [--markdown-font-size:0.875rem]"
          >
            <Suspense
              fallback={
                <pre className="text-text-secondary font-mono text-xs break-words whitespace-pre-wrap">
                  {displayText}
                </pre>
              }
            >
              <Markdown content={displayText} isLatestMessage={false} />
            </Suspense>
          </div>
        ) : isJson ? (
          <pre dir="ltr" className="max-h-[18.75rem] overflow-auto rounded pe-6 text-xs">
            <code className="hljs language-json !break-words !whitespace-pre-wrap">
              {displayText}
            </code>
          </pre>
        ) : (
          <pre
            dir="ltr"
            ref={outputRef}
            onScroll={terminal ? handleOutputScroll : undefined}
            className={cn(
              'max-h-[18.75rem] overflow-auto pe-6 text-xs break-words whitespace-pre-wrap',
              error && 'text-status-error font-mono',
              !error && structured && 'font-mono',
              !error && structured && (terminal ? 'text-text-primary' : 'text-text-secondary'),
              !error && !structured && 'text-text-primary font-sans text-sm',
            )}
          >
            {styled
              ? segments?.map((segment, i) =>
                  segment.text === '' ? null : (
                    <span key={i} className={segment.className}>
                      {segment.text}
                    </span>
                  ),
                )
              : displayText}
          </pre>
        )}
        <CopyButton
          isCopied={isCopied}
          onClick={handleCopy}
          disabled={contentPending}
          iconOnly
          compact
          label={localize('com_ui_copy')}
          /** Pinned to the top corner, 4px out from the text box, so it sits an
           *  even distance from the panel's top and end edges at any length. */
          className={cn('bg-presentation absolute -inset-e-1 -top-1 z-[1]', PANE_COPY_REVEAL)}
        />
      </div>
      {document && (
        <button
          type="button"
          className="text-text-secondary hover:text-text-primary focus-visible:ring-focus-subtle mt-1 inline-flex items-center gap-1 rounded text-xs focus-visible:ring-2 focus-visible:outline-hidden"
          onClick={() => setShowRaw((previous) => !previous)}
          aria-pressed={showRaw}
          data-testid="tool-output-raw-toggle"
        >
          {showRaw ? (
            <Eye className="size-3" aria-hidden="true" />
          ) : (
            <Code2 className="size-3" aria-hidden="true" />
          )}
          {showRaw ? localize('com_ui_preview') : localize('com_ui_view_raw')}
        </button>
      )}
      {error && rawError && rawError !== displayText && (
        <Button
          variant="link"
          size="bare"
          className="text-text-secondary mt-1 block text-xs underline"
          onClick={() => setShowErrorDetails((prev) => !prev)}
        >
          {localize('com_ui_details')}
        </Button>
      )}
      {showErrorDetails && rawError && (
        <pre
          dir="ltr"
          className="text-status-error mt-2 max-h-[12.5rem] overflow-auto font-mono text-xs break-words whitespace-pre-wrap"
        >
          {rawError}
        </pre>
      )}
    </div>
  );
}

export { isError, hasRenderableOutput };
