import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import copy from 'copy-to-clipboard';
import { Check, Copy } from 'lucide-react';
import { Button, IconButton } from '@librechat/client';
import { formatLetibotChipBytes } from 'librechat-data-provider';
import type { LetibotToolArgs, LetibotToolContract } from 'librechat-data-provider';
import { toolRefusal, useLetibotToolQuery } from '~/data-provider/Letibot/tool';
import { useLocalize } from '~/hooks';

/** Arguments lines a row shows before the rest waits behind its control. */
export const COLLAPSED_ARG_LINES = 8;

/**
 * The call's arguments as the panel prints them: an object pretty, a cut call as the bounded raw
 * text head-api sent (never half an object), and nothing when the call had none.
 */
export function argsText(args: LetibotToolArgs | null): string {
  if (args === null) {
    return '';
  }
  if (typeof args === 'string') {
    return args;
  }
  return Object.keys(args).length === 0 ? '' : JSON.stringify(args, null, 2);
}

/** The one refusal line a row shows, under the control that asked for the whole call. */
function Refusal({ message }: { message: string }) {
  return (
    <p
      role="alert"
      data-testid="letibot-tool-refusal"
      className="text-status-error border-border-inset border-t px-2 py-1.5 font-sans text-xs"
    >
      {message}
    </p>
  );
}

/** The control that reads the whole call; both sections share the one read. */
function LoadFull({
  testId,
  loading,
  onClick,
}: {
  testId: string;
  loading: boolean;
  onClick: () => void;
}) {
  const localize = useLocalize();
  return (
    <div className="border-border-inset border-t">
      <Button
        type="button"
        variant="disclosure"
        data-testid={testId}
        disabled={loading}
        onClick={onClick}
        className="max-md:min-h-10"
      >
        <span className="text-text-secondary py-1 pr-2 pl-2 font-sans text-xs font-normal">
          {loading
            ? localize('com_ui_letibot_tool_loading')
            : localize('com_ui_letibot_tool_load_full')}
        </span>
      </Button>
    </div>
  );
}

/**
 * The expanded panel of a letibot tool row: what the call was sent (version 2's arguments, folded
 * past a few lines) and the preview of what it returned, with what was cut of both. "Load full"
 * reads the whole call through the fork's own route, so the head's key never reaches the browser;
 * the whole answer replaces both halves. A call that changed a file draws its diff cards below the
 * row instead, so the output section stays out of it.
 */
export default function ToolPayload({
  tool,
  endpoint,
  model,
}: {
  tool: LetibotToolContract;
  /** The session's endpoint and model: the call is read by them and by its id. */
  endpoint?: string;
  model?: string;
}) {
  const localize = useLocalize();
  const argsBodyId = useId();
  const [wanted, setWanted] = useState(false);
  const [allArgs, setAllArgs] = useState(false);
  const [copied, setCopied] = useState(false);
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const query = useLetibotToolQuery(endpoint ?? '', model ?? '', tool.id, wanted);
  const whole = query.data;
  const args = whole ? whole.args : tool.args;
  const argsBytes = whole ? whole.args_bytes : tool.args_bytes;
  const argsTruncated = whole ? whole.args_truncated : tool.args_truncated;
  const output = whole ? whole.output : tool.output;
  const outputBytes = whole ? whole.output_bytes : tool.output_bytes;
  const outputTruncated = whole ? false : tool.output_truncated;

  const rawArgs = argsText(args);
  const argsLines = useMemo(() => rawArgs.split('\n'), [rawArgs]);
  const hiddenArgs = allArgs ? 0 : Math.max(0, argsLines.length - COLLAPSED_ARG_LINES);
  const shownArgs = hiddenArgs > 0 ? argsLines.slice(0, COLLAPSED_ARG_LINES).join('\n') : rawArgs;
  const showArgs = rawArgs.length > 0;
  const showOutput = tool.edits.length === 0 && (output.length > 0 || outputTruncated);
  const canLoad = tool.id !== '' && (endpoint ?? '') !== '' && (model ?? '') !== '';
  const loading = query.isFetching;
  const refusal = query.isError ? toolRefusal(query.error).message : '';

  const refetch = query.refetch;
  const load = useCallback(() => {
    if (wanted) {
      void refetch();
    } else {
      setWanted(true);
    }
  }, [wanted, refetch]);

  useEffect(() => () => clearTimeout(copiedTimer.current ?? undefined), []);

  const handleCopy = () => {
    if (!copy(output, { format: 'text/plain' })) {
      return;
    }
    setCopied(true);
    clearTimeout(copiedTimer.current ?? undefined);
    copiedTimer.current = setTimeout(() => setCopied(false), 2000);
  };

  const argsLoads = argsTruncated && canLoad;
  const outputLoads = showOutput && outputTruncated && canLoad;
  const copyLabel = copied ? localize('com_ui_copied') : localize('com_ui_letibot_copy_output');
  const argsSize = formatLetibotChipBytes(argsBytes);
  const outputSize = formatLetibotChipBytes(outputBytes);

  return (
    <div data-testid="letibot-tool-payload" className="w-full min-w-0 text-xs">
      {showArgs && (
        <section data-testid="letibot-tool-args" className="min-w-0">
          {/* Padding and type sit on the row: the kit's buttons keep to layout. */}
          <div className="flex items-center gap-1 py-1 pr-1.5 pl-2 max-md:py-0">
            <span className="text-text-secondary min-w-0 flex-1 truncate font-sans font-medium">
              {localize('com_ui_letibot_tool_arguments')}
            </span>
            {argsSize && (
              <span
                data-testid="letibot-tool-args-size"
                className="text-text-tertiary shrink-0 font-sans"
              >
                {argsSize}
              </span>
            )}
          </div>
          <pre
            id={argsBodyId}
            data-testid="letibot-tool-args-text"
            dir="ltr"
            className="border-border-inset bg-surface-code-body text-text-primary overflow-x-auto border-t px-2 py-1.5 font-mono break-words whitespace-pre-wrap"
          >
            {shownArgs}
          </pre>
          {hiddenArgs > 0 && (
            <div className="border-border-inset border-t">
              <Button
                type="button"
                variant="disclosure"
                data-testid="letibot-tool-args-show-all"
                aria-controls={argsBodyId}
                onClick={() => setAllArgs(true)}
                className="max-md:min-h-10"
              >
                <span className="text-text-secondary py-1 pr-2 pl-2 font-sans font-normal">
                  {localize('com_ui_letibot_show_all_lines', { 0: argsLines.length })}
                </span>
              </Button>
            </div>
          )}
          {argsLoads && (
            <LoadFull testId="letibot-tool-args-load-full" loading={loading} onClick={load} />
          )}
          {refusal !== '' && argsLoads && <Refusal message={refusal} />}
        </section>
      )}
      {showOutput && (
        <section
          data-testid="letibot-tool-output"
          className={showArgs ? 'border-border-inset min-w-0 border-t' : 'min-w-0'}
        >
          <div className="flex items-center gap-1 py-1 pr-1 pl-2 max-md:py-0">
            <span className="text-text-secondary min-w-0 flex-1 truncate font-sans font-medium">
              {localize('com_ui_letibot_tool_output')}
            </span>
            {outputSize && (
              <span
                data-testid="letibot-tool-output-size"
                className="text-text-tertiary shrink-0 font-sans"
              >
                {outputSize}
              </span>
            )}
            <IconButton
              type="button"
              data-testid="letibot-tool-output-copy"
              variant="ghost"
              size="xs"
              shape="square"
              label={copyLabel}
              title={copyLabel}
              onClick={handleCopy}
              className="max-md:size-10"
            >
              {copied ? (
                <Check className="size-3.5" aria-hidden="true" />
              ) : (
                <Copy className="size-3.5" aria-hidden="true" />
              )}
            </IconButton>
          </div>
          <pre
            role="region"
            aria-label={localize('com_ui_letibot_tool_output')}
            tabIndex={0}
            data-testid="letibot-tool-output-text"
            dir="ltr"
            className="focus-visible:ring-focus-subtle border-border-inset bg-surface-code-body text-text-primary max-h-64 overflow-auto px-2 py-1.5 font-mono break-words whitespace-pre-wrap focus-visible:ring-2 focus-visible:outline-hidden focus-visible:ring-inset"
          >
            {output}
          </pre>
          {outputLoads && (
            <LoadFull testId="letibot-tool-output-load-full" loading={loading} onClick={load} />
          )}
          {refusal !== '' && !argsLoads && outputLoads && <Refusal message={refusal} />}
          {whole && whole.full === false && (
            <p
              role="note"
              data-testid="letibot-tool-gone"
              className="text-text-secondary border-border-inset border-t px-2 py-1.5 font-sans"
            >
              {localize('com_ui_letibot_tool_gone')}
            </p>
          )}
        </section>
      )}
    </div>
  );
}
