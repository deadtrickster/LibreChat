import { useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { Button, TooltipAnchor } from '@librechat/client';
import {
  Constants,
  actionDelimiter,
  actionDomainSeparator,
  splitToolCallName,
} from 'librechat-data-provider';
import type { PartMetadata, TAttachment } from 'librechat-data-provider';
import type { CSSProperties, ReactNode } from 'react';
import type { ToolInfo, ToolInfoMatcher } from '../partTypes';
import {
  LoneGroupContext,
  SoleToolContext,
  useToolExpansion,
  useToolContentRequest,
  GeneratedToolLabelContext,
  toolPanelSpacingClassName,
} from '../../react/parts/disclosure';
import { isError, hasRenderableOutput } from '../../core/parts/output';
import useLazyCollapseBody from '../../react/parts/useLazyCollapseBody';
import { resolveToolCallPhase } from '../../core/parts/toolCallPhase';
import { getServerDisplayName, getToolDisplayLabel } from '../../core/parts/toolLabels';
import { toolFamilyOf, toolRowPhrase } from '../../core/parts/toolPhrases';
import { phraseArgKeys, useToolModelPhrase } from '../../react/parts/phrase';
import { useToolCallIntent } from '../../react/parts/intent';
import useProgress from '../../react/parts/useProgress';
import { hasToolParams } from '../../core/parts/params';
import { useMessagePartsHost } from '../../react/host';
import ToolIcon, { getToolIconType } from './ToolIcon';
import useRowHandoff from '../../react/parts/handoff';
import useExpandCollapse from './useExpandCollapse';
import { useToolPreparation } from './preparation';
import { AttachmentGroup } from './Attachment';
import { useFailedReveal } from './reveal';
import ToolCallInfo from './ToolCallInfo';
import ProgressText from './ProgressText';
import { TOOL_ROW_CLASSES } from './rows';
import { ToolAuthWarning } from './auth';
import ToolPayload from './ToolPayload';

const INFO_PANEL_CLASS = `${toolPanelSpacingClassName} border-border-light bg-surface-secondary overflow-hidden rounded-lg border`;

export type ToolCallProps = {
  initialProgress: number;
  clientToolCall?: true;
  isLast?: boolean;
  isSubmitting: boolean;
  toolCallId?: string;
  stepId?: string;
  name: string;
  /** For a call that somebody else's agent made. Shown in place of the name, which is then not
   *  read for a server, an action or a label, and the output is shown as the data it is. */
  title?: string;
  /** What the row says beside a title, also when the call failed. */
  subtitle?: string;
  /** A line of ours below the parameters and output. */
  note?: string;
  args: string | Record<string, unknown>;
  /**
   * The row's own words for the call — its name, what it was aimed at and how it ended — set by a
   * host that read them from a contract instead of a model-authored argument. The collapsed header
   * shows this ahead of the `intent` parsed out of `args`, so a row cannot lose its label to the
   * shape of an argument string it does not author.
   */
  headerLabel?: string;
  output?: string | null;
  /** What the expanded panel holds, when the caller draws its own; absent uses the host's. */
  infoBody?: ReactNode;
  /** The part is a preview of a longer call (see `PartMetadata.truncated`). */
  truncated?: boolean;
  /** Bytes of the whole output the preview stands for. */
  bytes?: number;
  /** What reads the whole call back; the panel offers `Load full` for it. */
  payloadRef?: string;
  /** What the fence said the call was doing (`PartMetadata.label`): the row's title until the
   *  catalog advertises one for the tool, and its fallback where the catalog never does. */
  label?: string;
  /** The head's own tool id (`PartMetadata.rawName`), kept beside the bridge for the label. */
  rawName?: string;
  /** What the call was aimed at (`PartMetadata.target`), the row's last resort for a title. */
  target?: string;
  attachments?: TAttachment[];
  auth?: string;
  hideAttachments?: boolean;
  onExpand?: () => void;
  runStepStatus?: PartMetadata['runStepStatus'];
  runStepDurationMs?: PartMetadata['runStepDurationMs'];
  toolPreparationStartedAt?: PartMetadata['toolPreparationStartedAt'];
  toolDispatchedAt?: PartMetadata['toolDispatchedAt'];
  toolPreparationDurationMs?: PartMetadata['toolPreparationDurationMs'];
  toolExecutionDurationMs?: PartMetadata['toolExecutionDurationMs'];
  /** Draws the expanded body in place of the parameters and output. */
  info?: ToolInfo;
  /** Finds such a body from the tool's name and server. `info` wins over it. */
  matchInfo?: ToolInfoMatcher;
};

export default function ToolCall({
  initialProgress = 0.1,
  clientToolCall,
  isLast = false,
  isSubmitting,
  toolCallId,
  stepId,
  name,
  title,
  subtitle: ownSubtitle,
  note,
  args: _args = '',
  headerLabel,
  output,
  infoBody,
  truncated = false,
  bytes,
  payloadRef,
  label,
  rawName,
  target,
  attachments,
  auth,
  hideAttachments = false,
  onExpand,
  runStepStatus,
  runStepDurationMs,
  toolPreparationStartedAt,
  toolDispatchedAt,
  toolPreparationDurationMs,
  toolExecutionDurationMs,
  info,
  matchInfo,
}: ToolCallProps): ReactNode {
  const {
    localize,
    mcpServerNames,
    labelTitles,
    mcpIconUrl: iconUrlForServer,
    mcpServerTitle: titleForServer,
    bindMCPOAuth,
    bindActionOAuth,
    openUrl,
    logError,
    renderAttachments,
  } = useMessagePartsHost().useToolCallChrome();
  const [oauthError, setOAuthError] = useState<string | null>(null);
  const [oauthBinding, setOAuthBinding] = useState<'pending' | 'bound' | 'failed'>('pending');

  const parsedAuthUrl = useMemo(() => {
    if (!auth) {
      return null;
    }
    try {
      return new URL(auth);
    } catch {
      return null;
    }
  }, [auth]);

  const { function_name, domain, isMCPToolCall, mcpServerName } = useMemo(() => {
    if (typeof name !== 'string') {
      return { function_name: '', domain: null, isMCPToolCall: false, mcpServerName: '' };
    }
    if (title != null || clientToolCall) {
      return {
        function_name: title ?? name,
        domain: null,
        isMCPToolCall: false,
        mcpServerName: '',
      };
    }
    if (name.includes(Constants.mcp_delimiter)) {
      const [func, server = ''] = splitToolCallName(name, mcpServerNames);
      const displayName = func === 'oauth' ? server : func;
      return {
        function_name: displayName || '',
        domain: server && (server.split(actionDomainSeparator).join('.') || null),
        isMCPToolCall: true,
        mcpServerName: server || '',
      };
    }

    if (parsedAuthUrl) {
      const redirectUri = parsedAuthUrl.searchParams.get('redirect_uri') || '';
      const mcpMatch = redirectUri.match(/\/api\/mcp\/([^/]+)\/oauth\/callback/);
      if (mcpMatch?.[1]) {
        return {
          function_name: mcpMatch[1],
          domain: null,
          isMCPToolCall: true,
          mcpServerName: mcpMatch[1],
        };
      }
    }

    const [func, _domain] = name.includes(actionDelimiter)
      ? name.split(actionDelimiter)
      : [name, ''];
    return {
      function_name: func || '',
      domain: _domain && (_domain.split(actionDomainSeparator).join('.') || null),
      isMCPToolCall: false,
      mcpServerName: '',
    };
  }, [name, title, clientToolCall, parsedAuthUrl, mcpServerNames]);

  const Info = useMemo(
    () =>
      info ?? matchInfo?.({ name, functionName: function_name ?? '', domain: domain || undefined }),
    [info, matchInfo, name, function_name, domain],
  );

  const displayFunctionName = useMemo(() => {
    /** A remote agent's step and a client tool name themselves; the parse above kept that name. */
    if (title != null || clientToolCall) {
      return function_name;
    }
    /** What the fence said the call was doing, when it said anything: it names the call where
     *  the id only names the tool. The catalog's own title for the tool outranks it once the
     *  title arrives, so both orders end at the same words the tool calls itself. */
    const own = label?.trim() ?? '';
    /** `oauth_mcp_<server>` is the sign-in placeholder an OAuth-gated server's call carries:
     *  it names the server, not a tool. */
    if (name.startsWith(`oauth${Constants.mcp_delimiter}`)) {
      return own || getServerDisplayName(mcpServerName, labelTitles);
    }
    /** A call whose MCP-ness came from its auth URL alone carries a placeholder id too. */
    if (isMCPToolCall && !name.includes(Constants.mcp_delimiter)) {
      return own || getServerDisplayName(mcpServerName, labelTitles);
    }
    /** An action id is `<tool>_action_<domain>`: the domain is the row's subtitle, so the
     *  tool half is what the label names. An MCP id resolves whole, so its per-tool title is found. */
    const labelSource = name.includes(actionDelimiter) ? function_name : name;
    const derived = getToolDisplayLabel(labelSource, localize, mcpServerNames, labelTitles, label);
    if (derived.trim() !== '') {
      return derived;
    }
    /** The catalogs are a refinement, never the title itself: the part carries its own words and
     *  the row falls back to them, so a collapsed row has a title before any query answers. */
    const fallback = [rawName, target, name]
      .map((word) => word?.trim() ?? '')
      .find((w) => w !== '');
    return fallback ?? localize('com_ui_tool_call_time');
  }, [
    title,
    clientToolCall,
    label,
    name,
    function_name,
    isMCPToolCall,
    mcpServerName,
    rawName,
    target,
    localize,
    mcpServerNames,
    labelTitles,
  ]);
  const mcpIconUrl = isMCPToolCall ? iconUrlForServer(mcpServerName) : undefined;

  const actionId = useMemo(() => {
    if (isMCPToolCall || !parsedAuthUrl) {
      return '';
    }
    const redirectUri = parsedAuthUrl.searchParams.get('redirect_uri') || '';
    const match = redirectUri.match(/\/api\/actions\/([^/]+)\/oauth\/callback/);
    return match?.[1] || '';
  }, [parsedAuthUrl, isMCPToolCall]);

  /**
   * Sets the CSRF cookie the OAuth callback checks when the provider redirects back, or returns
   * null when this prompt has nothing to bind.
   */
  const bindOAuth = useCallback((): Promise<void> | null => {
    const bindsMCP = isMCPToolCall && mcpServerName.length > 0;
    if (!bindsMCP && !actionId) {
      return null;
    }
    return (async () => {
      if (bindsMCP) {
        await bindMCPOAuth(mcpServerName);
      } else {
        await bindActionOAuth(actionId);
      }
    })();
  }, [isMCPToolCall, mcpServerName, actionId, bindMCPOAuth, bindActionOAuth]);

  const hasError = (typeof output === 'string' && isError(output)) || runStepStatus === 'failed';
  /**
   * The step's own terminal status wins when the run emitted one. The
   * `isSubmitting` heuristic below it is a whole-message inference: it cannot
   * tell which step actually stopped, so it holds every unfinished call in a
   * running state until the entire response ends and then flips them all to
   * cancelled at once. Retained as the fallback for messages saved before
   * `on_run_step_closed` and for endpoints that do not emit it.
   *
   * The status is authoritative on its own terms, deliberately not gated on
   * `hasError`, so output parsing cannot demote a stopped step back into an
   * in-flight state.
   */
  const clientToolPending = clientToolCall === true && output == null;
  const isClosed = runStepStatus != null || clientToolPending;

  const args = useMemo(() => {
    if (typeof _args === 'string') {
      return _args;
    }
    try {
      return JSON.stringify(_args, null, 2);
    } catch (e) {
      logError(
        'client/src/components/Chat/Messages/Content/ToolCall.tsx - Failed to stringify args',
        e,
      );
      return '';
    }
  }, [_args, logError]) as string | undefined;

  const hasInfo = useMemo(
    () =>
      infoBody != null || (args?.length ?? 0) > 0 || (output?.length ?? 0) > 0 || note != null,
    [infoBody, args, output, note],
  );
  /** The preference opens a card once it has output; a sole call opens on
   *  its arguments too, so a call that returned nothing still shows them. */
  const soleTool = useContext(SoleToolContext) === true;
  const authDomain = useMemo(() => {
    return parsedAuthUrl?.hostname ?? '';
  }, [parsedAuthUrl]);
  const mcpServerDisplayName = useMemo(() => {
    if (!isMCPToolCall || !mcpServerName) {
      return '';
    }
    const titled = titleForServer?.(mcpServerName)?.trim();
    if (titled) {
      return titled;
    }
    let decoded = mcpServerName;
    try {
      decoded = decodeURIComponent(mcpServerName);
    } catch {
      // Keep the raw segment when malformed percent-encoding appears.
    }
    if (decoded !== mcpServerName) {
      return titleForServer?.(decoded)?.trim() || decoded;
    }
    return mcpServerName;
  }, [isMCPToolCall, mcpServerName, titleForServer]);
  const signInTarget = mcpServerDisplayName || authDomain;

  /**
   * Both halves are load-bearing: passing 1 in stops `useProgress` scheduling
   * its 200ms interval, and masking the result makes the terminal value
   * observable on the same render rather than after the hook settles.
   */
  const rawProgress = useProgress(isClosed ? 1 : initialProgress);
  /**
   * One resolution, read by the label, the live region, the icon and the
   * shimmer alike. It also unifies two inputs that had drifted apart: the
   * cancellation inference read `initialProgress` while the label read the
   * animated `rawProgress`.
   */
  const phase = resolveToolCallPhase({
    runStepStatus,
    clientToolPending,
    displayProgress: rawProgress,
    reportedProgress: initialProgress,
    isSubmitting,
    hasError,
  });
  const showOAuth = Boolean(auth) && phase === 'running';

  const [expandedInfo, setShowInfo] = useToolExpansion(
    soleTool ? hasInfo : (output?.length ?? 0) > 0,
    /* A previewed call draws the payload panel's own control: the whole is read when the reader
       asks, not when the card opens. */
    !(infoBody == null && truncated),
  );
  /** A generated title can replace even a named MCP or action row. */
  const generatedLabel = useContext(GeneratedToolLabelContext);
  const streamedIntent = useToolCallIntent(title == null ? _args : undefined);
  /** The host's label wins outright: `intent` is a regex over the argument buffer, and a row whose
   *  host already named the call has no reason to depend on that parse to keep its label. */
  const intent = headerLabel?.trim() ? headerLabel.trim() : streamedIntent;
  const isActionCall = domain != null && domain !== '';
  const loneGroup = useContext(LoneGroupContext);
  /** The cheap, identity and phase checks run first: a streaming call re-renders
   *  on every argument delta, and the panel check parses its payload. */
  const bare =
    title == null &&
    (phase === 'completed' || (generatedLabel && phase === 'failed')) &&
    (generatedLabel ||
      ((soleTool || loneGroup) && !isMCPToolCall && !isActionCall && intent == null)) &&
    hasInfo &&
    (infoBody != null || hasToolParams(args) || hasRenderableOutput(output));
  const showInfo = bare || expandedInfo;
  /** A bare panel is open without the reader expanding it, so it asks for the stored part too. */
  useToolContentRequest(bare && !(infoBody == null && truncated));
  const { style: expandStyle, ref: expandRef } = useExpandCollapse(showInfo);
  const rowRef = useRowHandoff(bare);
  const revealBareFailure = useCallback(
    (claimFocus: () => boolean) => {
      if (!claimFocus()) return;
      const panel = expandRef.current;
      if (panel == null) return;
      panel.setAttribute('tabindex', '-1');
      panel.focus({ preventScroll: true });
    },
    [expandRef],
  );
  useFailedReveal(bare && phase === 'failed', revealBareFailure);

  const { shouldRenderBody, mountBody, handleTransitionEnd } = useLazyCollapseBody(showInfo);

  /**
   * Binds when the sign-in prompt appears instead of on tap, so the tap opens the provider
   * synchronously: an iOS home-screen app drops a tab opened after an awaited request. The button
   * stays disabled until the bind lands, so the provider cannot redirect back before its cookie.
   */
  useEffect(() => {
    if (!showOAuth) {
      return;
    }
    const binding = bindOAuth();
    if (binding == null) {
      setOAuthBinding('bound');
      return;
    }
    let active = true;
    setOAuthBinding('pending');
    binding.then(
      () => {
        if (active) {
          setOAuthBinding('bound');
        }
      },
      (error: unknown) => {
        logError('Failed to bind OAuth CSRF cookie', error);
        if (active) {
          setOAuthBinding('failed');
        }
      },
    );
    return () => {
      active = false;
    };
  }, [showOAuth, auth, bindOAuth, logError]);

  const handleOAuthClick = useCallback(() => {
    if (!auth || oauthBinding === 'pending') {
      return;
    }
    if (oauthBinding === 'bound') {
      setOAuthError(null);
      openUrl(auth);
      /**
       * Live prompts share one CSRF cookie per callback path, so the last prompt to bind owns it.
       * The tapped prompt claims it again after opening; the provider cannot redirect back before
       * the user signs in, and the session cookie from the earlier bind covers a faster callback.
       */
      bindOAuth()?.catch((error: unknown) => {
        logError('Failed to bind OAuth CSRF cookie', error);
      });
      return;
    }
    setOAuthError(localize('com_ui_oauth_error_generic'));
    setOAuthBinding('pending');
    (bindOAuth() ?? Promise.resolve()).then(
      () => {
        setOAuthBinding('bound');
        setOAuthError(null);
      },
      (error: unknown) => {
        logError('Failed to bind OAuth CSRF cookie', error);
        setOAuthBinding('failed');
      },
    );
  }, [auth, oauthBinding, bindOAuth, localize, openUrl, logError]);

  const handleToggleInfo = useCallback(() => {
    mountBody();
    if (!showInfo) {
      onExpand?.();
    }
    setShowInfo(!showInfo);
  }, [mountBody, onExpand, setShowInfo, showInfo]);

  /** A failed call's reason rides the phrase itself (`Couldn't read x - 403`), so the row keeps
   *  no separate subtitle, and no server name either: the row says what happened. A remote
   *  agent's step keeps the subtitle it sent. */
  const subtitle = title != null ? ownSubtitle : undefined;

  /** Model-authored live label, streamed as the first args key (injected by
   *  the `tool_intents` capability); persists as the settled label.
   *  Completion is a UI state, not a tense change. */
  const preparationText = useToolPreparation();
  /** One call as the sentence the reader sees, out of the one phrase table every row shares:
   *  present tense while it runs, past once it settled, "Couldn't …" when it failed or stopped.
   *  A model's own wording stands in where no family template covers the tool. */
  const modelWords = intent ?? preparationText;
  /** A settled call no template covers and no model words name: the host's small model is asked
   *  for a sentence, by the call's shape, and the table's fallback stands until it answers. */
  const askable = modelWords == null && phase === 'completed' && toolFamilyOf(name) === 'unknown';
  const phraseAsk = useMemo(
    () =>
      askable && name !== '' && title == null
        ? { name, argKeys: phraseArgKeys(_args), target: target?.trim() ?? '' }
        : null,
    [askable, name, _args, target, title],
  );
  const askedPhrase = useToolModelPhrase(phraseAsk);
  const modelPhrase = modelWords != null ? { done: modelWords, running: modelWords } : askedPhrase;
  const phrase = (running: boolean): string =>
    toolRowPhrase({
      name,
      args: _args,
      output,
      target,
      label,
      displayTitle: displayFunctionName,
      outcome: phase === 'failed' ? 'failed' : runStepStatus,
      running,
      cancelled: phase === 'cancelled',
      modelPhrase,
    });
  const inProgressText = phrase(true);
  const getFinishedText = () => {
    /** A client tool hands the call to the reader's app: it was requested, not run. */
    if (phase === 'delegated') {
      return localize('com_ui_client_tool_requested', { 0: displayFunctionName });
    }
    /** Nothing says that it ran: a remote agent can report a call that still waits for approval. */
    if (title != null && output == null && phase === 'completed') {
      return title;
    }
    return phrase(false);
  };

  /* A call the stream has barely named yet is not drawn; a part that carries its own rawName or
     target already names it, so the row is drawn from those alone. */
  if (!isLast && (!function_name || function_name.length === 0) && !rawName && !target && !output) {
    return null;
  }

  return (
    <>
      {/* The live region carries the same sentence the row shows: present tense while it runs,
          settled once it ends, so a screen reader hears one phrase per state and never a
          contradiction between "running" and "completed". */}
      <span className="sr-only" aria-live="polite" aria-atomic="true">
        {phase === 'running' ? inProgressText : getFinishedText()}
      </span>
      {!bare && (
        <div
          className={TOOL_ROW_CLASSES}
          ref={rowRef}
          data-testid="tool-call"
          data-tool-call-id={toolCallId}
          data-task-tool-call={toolCallId}
          data-task-step={stepId}
        >
          <ProgressText
            phase={phase}
            onClick={handleToggleInfo}
            inProgressText={inProgressText}
            authText={
              phase === 'running' && authDomain.length > 0
                ? localize('com_ui_requires_auth')
                : undefined
            }
            finishedText={finishedText}
            subtitle={subtitle}
            durationMs={runStepDurationMs}
            toolPreparationDurationMs={toolPreparationDurationMs}
            toolExecutionDurationMs={toolExecutionDurationMs}
            phaseStartAt={toolDispatchedAt ?? toolPreparationStartedAt}
            phaseStepId={stepId}
            icon={
              <ToolIcon
                type={getToolIconType(title != null || clientToolCall ? '' : name)}
                iconUrl={mcpIconUrl}
                isAnimating={phase === 'running'}
              />
            }
            hasInput={hasInfo}
            isExpanded={showInfo}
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
        onTransitionEnd={handleTransitionEnd}
        data-tool-call-output-id={toolCallId}
      >
        <div className="min-h-0 overflow-hidden" ref={expandRef}>
          {hasInfo && shouldRenderBody && (
            <div className={INFO_PANEL_CLASS}>
              {infoBody ??
                (truncated ? (
                  <ToolPayload
                    args={_args}
                    output={output}
                    truncated={truncated}
                    bytes={bytes}
                    payloadRef={payloadRef}
                  />
                ) : Info ? (
                  <Info
                    name={name}
                    args={args ?? ''}
                    output={output}
                    functionName={function_name}
                    domain={domain || undefined}
                  />
                ) : (
                  <ToolCallInfo
                    input={args ?? ''}
                    output={output}
                    name={title != null ? undefined : name}
                    variant={title != null ? 'data' : 'default'}
                  />
                ))}
              {note && <p className="text-text-secondary px-3 pb-3 text-xs">{note}</p>}
            </div>
          )}
        </div>
      </div>
      {showOAuth && (
        <div className="flex w-full flex-col gap-2.5">
          <div className="mt-2 mb-1">
            <TooltipAnchor
              description={authDomain}
              side="top"
              enabled={Boolean(
                mcpServerDisplayName && authDomain && authDomain !== mcpServerDisplayName,
              )}
              render={
                <Button
                  variant="default"
                  rel="noopener noreferrer"
                  className="h-auto min-h-10 max-w-full text-start whitespace-normal"
                  disabled={oauthBinding === 'pending'}
                  aria-busy={oauthBinding === 'pending'}
                  onClick={handleOAuthClick}
                >
                  {localize('com_ui_sign_in_to_domain', { 0: signInTarget })}
                </Button>
              }
            />
          </div>
          {oauthError && (
            <p role="alert" className="text-text-destructive text-sm">
              {oauthError}
            </p>
          )}
          <ToolAuthWarning />
        </div>
      )}
      {!hideAttachments &&
        attachments != null &&
        attachments.length > 0 &&
        (renderAttachments ? (
          renderAttachments(attachments)
        ) : (
          <AttachmentGroup attachments={attachments} />
        ))}
    </>
  );
}
