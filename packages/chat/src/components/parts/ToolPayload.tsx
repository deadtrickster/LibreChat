import React, { useCallback, useContext, useEffect, useId, useMemo, useRef, useState } from 'react';
import copy from 'copy-to-clipboard';
import { Check, Copy } from 'lucide-react';
import { Button, IconButton, useLocalize } from '@librechat/client';
import { ToolContentPendingContext, ToolContentRequestContext } from '../../react/parts/disclosure';
import { ToolPayloadLoaderContext } from '../../react/parts/payload';
import type { ToolPayloadFull } from '../../react/parts/payload';

/** Arguments lines a row shows before the rest waits behind its control. */
export const COLLAPSED_ARG_LINES: number = 8;

/**
 * The call's arguments as the panel prints them: an object pretty, a cut call as the bounded raw
 * text the callee sent (never half an object), and nothing when the call had none.
 */
export function argsText(args: string | Record<string, unknown> | null | undefined): string {
  if (args == null) {
    return '';
  }
  if (typeof args === 'string') {
    return args;
  }
  return Object.keys(args).length === 0 ? '' : JSON.stringify(args, null, 2);
}

/** Bytes as the panel labels them: `18 B`, `1 KB`, `11 KB`, `1.3 MB`, and nothing for no size. */
export function formatPayloadBytes(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) {
    return '';
  }
  if (bytes < 1000) {
    return `${Math.round(bytes)} B`;
  }
  const scale = bytes < 1_000_000 ? 1000 : 1_000_000;
  const value = bytes / scale;
  const shown = value >= 10 ? Math.round(value) : Math.round(value * 10) / 10;
  return `${shown} ${scale === 1000 ? 'KB' : 'MB'}`;
}

/**
 * What the expanded panel of a tool row draws: the call's arguments as the part kept them (folded
 * past a few lines) and its output preview, with a `Load full (N KB)` control when the part says
 * the whole call exists and names it in `payloadRef`. The whole is read lazily through the host's
 * loader — or, for a native part the server sent as a preview, by asking the enclosing part to
 * load its stored copy — and replaces both halves, so copy hands out the whole text. A call whose
 * files are drawn as diffs under the row passes `hideOutput`: the raw output would say it twice.
 */
export type ToolPayloadProps = {
  /** The call's arguments: the object, or the bounded raw text of one too long to carry. */
  args?: string | Record<string, unknown> | null;
  /** What the call returned, or the preview of it while `truncated`. */
  output?: string | null;
  /** The part is a preview: the whole call exists and `payloadRef` reads it back. */
  truncated?: boolean;
  /** Bytes of the whole output, for the control's size. */
  bytes?: number;
  /** What reads the whole call back; handed to the host's loader verbatim. */
  payloadRef?: string;
  /** The call's files are drawn as diffs under the row: the output section stays out of the panel. */
  hideOutput?: boolean;
};

/** The one refusal line a row shows, under the control that asked for the whole call. */
function Refusal({ message }: { message: string }) {
  return (
    <p
      role="alert"
      data-testid="tool-payload-refusal"
      className="text-status-error border-border-inset border-t px-2 py-1.5 font-sans text-xs"
    >
      {message}
    </p>
  );
}

export default function ToolPayload({
  args,
  output,
  truncated = false,
  bytes,
  payloadRef,
  hideOutput = false,
}: ToolPayloadProps): React.ReactElement | null {
  const localize = useLocalize();
  const argsBodyId = useId();
  const loader = useContext(ToolPayloadLoaderContext);
  const requestFullPart = useContext(ToolContentRequestContext);
  const contentPending = useContext(ToolContentPendingContext);
  const [wanted, setWanted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [whole, setWhole] = useState<ToolPayloadFull | null>(null);
  const [failure, setFailure] = useState('');
  const [allArgs, setAllArgs] = useState(false);
  const [copied, setCopied] = useState(false);
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const ref = payloadRef ?? '';
  const loaded = whole != null;
  const loading = busy;
  const knownArgs = whole?.args ?? args;
  const knownOutput = whole?.output ?? output ?? '';
  const knownBytes = whole?.bytes ?? bytes;
  const gone = whole?.full === false;

  const rawArgs = argsText(knownArgs);
  const argsLines = useMemo(() => rawArgs.split('\n'), [rawArgs]);
  const hiddenArgs = allArgs ? 0 : Math.max(0, argsLines.length - COLLAPSED_ARG_LINES);
  const shownArgs = hiddenArgs > 0 ? argsLines.slice(0, COLLAPSED_ARG_LINES).join('\n') : rawArgs;
  const showArgs = rawArgs.length > 0;
  const showOutput = !hideOutput && (knownOutput.length > 0 || (truncated && knownBytes != null));
  /** The whole can be read: the part is a preview and either the host reads it or the part loads. */
  const canLoad =
    truncated && !loaded && ref !== '' && (loader != null || (!wanted && requestFullPart != null));
  /** Copy hands out what is on screen, so a preview — or a part still loading — is not copied. */
  const copyBlocked = (truncated && !loaded) || contentPending;
  const refusal = failure;

  useEffect(() => () => clearTimeout(copiedTimer.current ?? undefined), []);

  const load = useCallback(() => {
    if (busy || !canLoad) {
      return;
    }
    setFailure('');
    setWanted(true);
    if (loader == null) {
      /* Nothing to read here: the enclosing part fetches its stored copy and redraws with it. */
      requestFullPart?.();
      return;
    }
    setBusy(true);
    loader(ref)
      .then((answer) => setWhole(answer))
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : '';
        setFailure(message !== '' ? message : localize('com_ui_tool_content_error'));
      })
      .finally(() => setBusy(false));
  }, [busy, canLoad, loader, ref, requestFullPart, localize]);

  const handleCopy = () => {
    if (copyBlocked || !copy(knownOutput, { format: 'text/plain' })) {
      return;
    }
    setCopied(true);
    clearTimeout(copiedTimer.current ?? undefined);
    copiedTimer.current = setTimeout(() => setCopied(false), 2000);
  };

  const copyLabel = copied ? localize('com_ui_copied') : localize('com_ui_tool_copy_output');
  const outputSize = formatPayloadBytes(knownBytes);
  const loadLabel = loading
    ? localize('com_ui_loading')
    : outputSize !== ''
      ? localize('com_ui_tool_load_full_size', { 0: outputSize })
      : localize('com_ui_tool_load_full');

  if (!showArgs && !showOutput && !canLoad && refusal === '' && !gone) {
    return null;
  }

  return (
    <div data-testid="tool-payload" className="w-full min-w-0 text-xs">
      {showArgs && (
        <section data-testid="tool-payload-args" className="min-w-0">
          {/* Padding and type sit on the row: the kit's buttons keep to layout. */}
          <div className="flex items-center gap-1 py-1 pr-1.5 pl-2 max-md:py-0">
            <span className="text-text-secondary min-w-0 flex-1 truncate font-sans font-medium">
              {localize('com_ui_tool_arguments')}
            </span>
          </div>
          <pre
            id={argsBodyId}
            data-testid="tool-payload-args-text"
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
                data-testid="tool-payload-args-show-all"
                aria-controls={argsBodyId}
                onClick={() => setAllArgs(true)}
                className="max-md:min-h-10"
              >
                <span className="text-text-secondary py-1 pr-2 pl-2 font-sans font-normal">
                  {localize('com_ui_tool_show_all_lines', { 0: argsLines.length })}
                </span>
              </Button>
            </div>
          )}
        </section>
      )}
      {showOutput && (
        <section
          data-testid="tool-payload-output"
          className={showArgs ? 'border-border-inset min-w-0 border-t' : 'min-w-0'}
        >
          <div className="flex items-center gap-1 py-1 pr-1 pl-2 max-md:py-0">
            <span className="text-text-secondary min-w-0 flex-1 truncate font-sans font-medium">
              {localize('com_ui_tool_output')}
            </span>
            {outputSize !== '' && (
              <span
                data-testid="tool-payload-output-size"
                className="text-text-tertiary shrink-0 font-sans"
              >
                {outputSize}
              </span>
            )}
            <IconButton
              type="button"
              data-testid="tool-payload-output-copy"
              variant="ghost"
              size="xs"
              shape="square"
              label={copyLabel}
              title={copyLabel}
              disabled={copyBlocked}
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
            aria-label={localize('com_ui_tool_output')}
            tabIndex={0}
            data-testid="tool-payload-output-text"
            dir="ltr"
            className="focus-visible:ring-focus-subtle border-border-inset bg-surface-code-body text-text-primary max-h-64 overflow-auto px-2 py-1.5 font-mono break-words whitespace-pre-wrap focus-visible:ring-2 focus-visible:outline-hidden focus-visible:ring-inset"
          >
            {knownOutput}
          </pre>
        </section>
      )}
      {canLoad && (
        <div className="border-border-inset border-t">
          <Button
            type="button"
            variant="disclosure"
            data-testid="tool-payload-load-full"
            disabled={loading}
            onClick={load}
            className="max-md:min-h-10"
          >
            <span className="text-text-secondary py-1 pr-2 pl-2 font-sans text-xs font-normal">
              {loadLabel}
            </span>
          </Button>
        </div>
      )}
      {refusal !== '' && <Refusal message={refusal} />}
      {gone && (
        <p
          role="note"
          data-testid="tool-payload-gone"
          className="text-text-secondary border-border-inset border-t px-2 py-1.5 font-sans"
        >
          {localize('com_ui_tool_output_gone')}
        </p>
      )}
    </div>
  );
}
