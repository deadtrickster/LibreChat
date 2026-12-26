import { memo, useRef, useMemo, useEffect, useState, Suspense, useCallback } from 'react';
import { useRecoilValue } from 'recoil';
import { useWatch } from 'react-hook-form';
import { useAtom, useAtomValue, useSetAtom } from 'jotai';
import { useNavigate } from 'react-router-dom';
import { isInlineablePastedText } from '@librechat/chat';
import { useDirection } from '@radix-ui/react-direction';
import { useConversationPersonasQuery } from 'librechat-data-provider/react-query';
import {
  submitFromComposer,
  composerClearance,
  ComposerField,
  ComposerFrame,
} from '@librechat/chat/components';
import {
  PastedTextDialog,
  QuoteButton,
  composerHintId,
  ComposerHints as Hints,
} from '@librechat/chat/components';
import {
  useSteering,
  useComposerItems,
  showStopButtonByIndex,
  turnRefusalFamily,
  useComposerRestoreHost,
  pendingProposalEditsByConvoId,
} from '@librechat/chat/react';
import {
  Constants,
  foldOperatorEdits,
  Permissions,
  PermissionTypes,
  isAgentsEndpoint,
  isAssistantsEndpoint,
} from 'librechat-data-provider';
import type { TChatProject, TMessage, TConversation } from 'librechat-data-provider';
import type { QueuedMessageContext } from '@librechat/chat';
import type { SetterOrUpdater } from 'recoil';
import type { ExtendedFile, FileSetter, ConvoGenerator, TAskFunction } from '~/common';
import { turnRefusalSentence } from '~/hooks/Messages/turnRefusal';
import {
  useTextarea,
  useAutoSave,
  useLocalize,
  useRequiresKey,
  useHandleKeyUp,
  useQueryParams,
  useSubmitMessage,
  useFocusChatEffect,
  useCodeWorkspace,
  useOnline,
} from '~/hooks';
import {
  cn,
  getModelSpec,
  hasIncompleteFiles,
  getComposerDraftId,
  getPendingDraftId,
  clearAllDrafts,
  getFilesDraftCached,
  isPastedTextFileMarked,
} from '~/utils';
import {
  useChatContext,
  useChatFormContext,
  useAddedChatContext,
  BadgeRowProvider,
} from '~/Providers';
import { onGreetingSettled, canClaimWelcomeFocus, isTouchFirst } from '../welcome';
import useDiscardPastedFiles from '~/hooks/Files/useDiscardPastedFiles';
import LetibotNoticeBanner from '~/components/Letibot/NoticeBanner';
import { LetibotAnnouncePill } from '~/components/Letibot/Banners';
import { letibotPromptSentAtom } from '~/components/Letibot/state';
import useComposerRestore from '~/hooks/Input/useComposerRestore';
import { useChatSettings } from '~/Providers/ChatSettingsContext';
import usePastedTextEdit from '~/hooks/Files/usePastedTextEdit';
import { useLetibotStop } from '~/hooks/Letibot/useLetibotStop';
import PersonaVoice from '~/components/Personas/PersonaVoice';
import { useTargetContext } from '~/Providers/TargetContext';
import useAttachTarget from '~/hooks/Input/useAttachTarget';
import { useSendOnRelease } from '~/hooks/Input/pushToTalk';
import CardDockHost from '~/components/Chat/Input/CardDockHost';
import AssistantDock from '~/components/Assistant/AssistantDock';
import { chatDirectionAtom } from '~/store/chatDirection';
import { useSocialEnabled } from '~/data-provider/Social';
import ProjectLandingChip from '../ProjectLandingChip';
import useHasAccess from '~/hooks/Roles/useHasAccess';
import useDictation from '~/hooks/Input/useDictation';
import { useGetStartupConfig } from '~/data-provider';
import { lazyWithRecovery } from '~/lib/assets/lazy';
import LetibotStatusBar from '~/components/Letibot/StatusBar';
import MessageColumn from '~/components/Letibot/MessageColumn';
import OfflineNotice from './OfflineNotice';
import { useLetibotFollow } from '~/hooks/Letibot/useLetibotFollow';
import TextareaHeader from './TextareaHeader';
import AutoPlayAudio from './AutoPlayAudio';
import { mainTextareaId } from '~/common';
import Actions from './Composer/Actions';
import Queue from './Composer/Queue';
import Tray from './Composer/Tray';
import Bar from './Composer/Bar';
import { useQueryClient } from '@tanstack/react-query';
import { QueryKeys, appendSelectionBlock } from 'librechat-data-provider';
import type { TMessage as TSelectionMessage } from 'librechat-data-provider';
import { SelectionAttached, SelectionBar, selectionBlock, useSelection } from '~/selection';
import useRegionCrops from '~/selection/image/useRegionCrops';
import store from '~/store';

/**
 * The composer's popovers, dialogs and code-workspace controls render nothing until a trigger
 * (`/`, `@`, `+`, an approval, a workspace), so they load after the chat has painted
 * instead of with it. Each sits under a null Suspense fallback: it shows nothing either way.
 */
const CodeWorkspaceMenu = lazyWithRecovery(() => import('./CodeWorkspaceMenu'));
const CodeApprovalMenu = lazyWithRecovery(() => import('./CodeApprovalMenu'));
const PromptsCommand = lazyWithRecovery(() => import('./PromptsCommand'));
const SkillsCommand = lazyWithRecovery(() => import('./SkillsCommand'));
const ToolDialogs = lazyWithRecovery(() => import('./ToolDialogs'));
const Mention = lazyWithRecovery(() => import('./Mention'));
const MentionInChat = lazyWithRecovery(() => import('~/components/Social/MentionInChat'));
const PersonaMention = lazyWithRecovery(
  () => import('~/components/Personas/PersonaMentionPopover'),
);

interface ChatFormProps {
  index: number;
  placeholder?: string;
  project?: TChatProject;
  /** The host is reconciling the requested route with its conversation record. */
  routePending: boolean;
  /** Owned by ChatView: which layout the composer sits in — the welcome screen
   *  floats or bottoms it out, a conversation ends the page with it. */
  isLandingPage: boolean;
  /** Owned by the host: the persisted preference for whether Enter sends the
   *  message (vs. queues a newline). The composer only consumes it. */
  enterToSend: boolean;
  /** Owned by the host: the Auto Send Text preference dictation consumes. */
  autoSendText: number;
  /** Owned by the host: whether the shell has loaded the speech settings yet;
   *  dictation stays off until it has. */
  speechSettingsInitialized: boolean;
  /** Owned by the host: the app-level preference for where the welcome-screen
   *  composer sits. The chat feature only consumes it. */
  centerFormOnLanding: boolean;
  /** Owned by ChatView: whether a footer bar renders under this band. It is an
   *  absolutely positioned bar in a zero-height wrapper, so the clearance here
   *  is the only thing keeping it off the composer. True on the welcome screen,
   *  which always carries one, and in a conversation whose deployment
   *  configured footer content of its own. */
  footerBelow: boolean;
  /** From ChatContext: individual values so memo can compare them */
  files: Map<string, ExtendedFile>;
  setFiles: FileSetter;
  conversation: TConversation | null;
  setConversation: SetterOrUpdater<TConversation | null>;
  isSubmitting: boolean;
  setFilesLoading: React.Dispatch<React.SetStateAction<boolean>>;
  newConversation: ConvoGenerator;
  handleStopGenerating: (e: React.MouseEvent<HTMLButtonElement>) => void;
  stopGenerating: () => void;
}

const ChatForm = memo(function ChatForm({
  index,
  placeholder,
  project,
  routePending,
  isLandingPage,
  enterToSend,
  autoSendText,
  speechSettingsInitialized,
  footerBelow,
  centerFormOnLanding,
  files,
  setFiles,
  conversation,
  setConversation,
  isSubmitting,
  setFilesLoading,
  newConversation,
  handleStopGenerating,
  stopGenerating,
}: ChatFormProps) {
  const submitButtonRef = useRef<HTMLButtonElement>(null);
  const textAreaRef = useRef<HTMLTextAreaElement>(null);
  /** The palette anchors to the whole composer, not to its own button, so it
   *  spans the composer width and sits flush above it. */
  const composerBoxRef = useRef<HTMLDivElement>(null);
  useFocusChatEffect(textAreaRef);
  const localize = useLocalize();

  const [, setIsScrollable] = useState(false);
  const [isTextAreaFocused, setIsTextAreaFocused] = useState(false);

  const SpeechToText = useRecoilValue(store.speechToText);
  const TextToSpeech = useRecoilValue(store.textToSpeech);
  const chatDirection = useAtomValue(chatDirectionAtom);
  const automaticPlayback = useRecoilValue(store.automaticPlayback);
  const maximizeChatSpace = useRecoilValue(store.maximizeChatSpace);
  const { isTemporary } = useChatSettings();

  const [showStopButton, setShowStopButton] = useAtom(showStopButtonByIndex(index));
  const plusPopoverAtom = useMemo(() => store.showPlusPopoverFamily(index), [index]);
  const mentionPopoverAtom = useMemo(() => store.showMentionPopoverFamily(index), [index]);

  const { requiresKey } = useRequiresKey();
  const target = useTargetContext();
  /** An answered card whose turn still runs streams the rest of it into this chat. */
  const startLetibotFollow = useLetibotFollow();
  const methods = useChatFormContext();
  const {
    generateConversation,
    conversation: addedConvo,
    setConversation: setAddedConvo,
  } = useAddedChatContext();
  const { data: startupConfig } = useGetStartupConfig();
  const socialEnabled = useSocialEnabled();

  const endpoint = useMemo(
    () => conversation?.endpointType ?? conversation?.endpoint,
    [conversation?.endpointType, conversation?.endpoint],
  );
  const modelSpec = useMemo(
    () => getModelSpec({ specName: conversation?.spec, startupConfig }),
    [conversation?.spec, startupConfig],
  );
  const filesLoading = useMemo(() => hasIncompleteFiles(files), [files]);
  /** Agents and assistants carry their own tool configuration, so the composer's
   *  ephemeral tool controls only apply elsewhere, and a spec can suppress them
   *  outright. Same gate the old `showEphemeralBadges` prop applied. */
  const showTools = useMemo(
    () =>
      !!endpoint &&
      modelSpec?.hideBadgeRow !== true &&
      !isAgentsEndpoint(endpoint) &&
      !isAssistantsEndpoint(endpoint),
    [endpoint, modelSpec?.hideBadgeRow],
  );
  const conversationId = useMemo(
    () => conversation?.conversationId ?? Constants.NEW_CONVO,
    [conversation?.conversationId],
  );
  const isNewConversation = conversationId === '' || conversationId === Constants.NEW_CONVO;
  /** A letibot session is asked to stop before its stream is aborted; elsewhere this is the abort. */
  const stop = useLetibotStop({
    endpoint: conversation?.endpoint,
    model: conversation?.model,
    conversationId,
    isSubmitting,
    stop: handleStopGenerating,
  });
  /** Whisper spells the names it is handed: every persona alias here, and the chat's bot. */
  const { data: chatPersonas } = useConversationPersonasQuery(conversationId, {
    enabled: socialEnabled && !isNewConversation,
  });
  const sttPrompt = useCallback(() => {
    const names: string[] = [];
    const add = (label: unknown) => {
      const name = typeof label === 'string' ? label.trim() : '';
      if (name && !names.includes(name)) {
        names.push(name);
      }
    };
    for (const persona of chatPersonas ?? []) {
      add(persona.handle);
      for (const alias of persona.aliases ?? []) {
        add(alias);
      }
      add(persona.name);
    }
    add('Bot');
    add('Бот');
    add(conversation?.modelLabel);
    return names.join(', ');
  }, [chatPersonas, conversation?.modelLabel]);
  /**
   * The quote feature merges excerpts server-side in `BaseClient.sendMessage`,
   * which the Assistants endpoints bypass, so hide the UI there rather than
   * letting users queue quotes the assistant never receives.
   */
  const quotesEnabled = useMemo(() => !isAssistantsEndpoint(endpoint), [endpoint]);

  const disableInputs = !!requiresKey;

  /** Skipped on touchscreens so a tap does not raise the keyboard. */
  const focusTextArea = useCallback(() => {
    if (window.matchMedia?.('(pointer: coarse)').matches) {
      return;
    }
    textAreaRef.current?.focus();
  }, []);

  /** The welcome screen hands the composer its focus once the greeting has finished
   * landing, so the caret arrives as the screen settles rather than before it. The cue
   * is a timer, so it is honoured only while nothing else holds focus or has a popup
   * open (`canClaimWelcomeFocus`), and never on a touchscreen, where focus would raise
   * the keyboard over the welcome screen. Only the welcome screen announces it. */
  useEffect(
    () =>
      onGreetingSettled(() => {
        if (!isTouchFirst() && canClaimWelcomeFocus()) {
          textAreaRef.current?.focus();
        }
      }),
    [],
  );

  /** Actions that consume the composer from inside a popup (the during-run
   * hovercard) sit in exempted popup content, so they restore focus themselves. */
  const consumeComposer = useCallback(() => {
    methods.reset();
    focusTextArea();
  }, [methods, focusTextArea]);

  const handleTextareaFocus = useCallback(() => {
    setIsTextAreaFocused(true);
  }, []);

  const handleTextareaBlur = useCallback(() => {
    setIsTextAreaFocused(false);
  }, []);

  const textValue = useWatch({ control: methods.control, name: 'text' });

  const { consumeDraft, preserveText, settleText } = useAutoSave({
    index,
    files,
    setFiles,
    textAreaRef,
    conversationId,
    isSubmitting,
  });

  const {
    isPreparing: isPreparingFromUrl,
    settingsError: urlSettingsError,
    clearSettingsError,
  } = useQueryParams({
    textAreaRef,
    routePending,
    targetReady: target.ready,
    onBeforePrompt: preserveText,
    onPromptSettled: settleText,
  });

  const discardFiles = useDiscardPastedFiles(index, conversationId);
  const pastedTextEdit = usePastedTextEdit({ index, files, setFiles, textAreaRef });

  /** Provenance, not the filename, decides which chips are pastes: a user can deliberately
   * upload a `pasted-text.txt`. Restored provenance comes from the files draft; marks made
   * this session are read live from the registry, so new pastes need no recompute. */
  const pastedTextFileIds = useMemo(() => {
    const draftId = getComposerDraftId(index, conversationId, isSubmitting);
    const draftIds = getFilesDraftCached(draftId).pastedTextIds ?? [];
    return new Set<string>(draftIds);
  }, [index, conversationId, isSubmitting]);
  const isPastedTextFile = useCallback(
    (file: ExtendedFile) =>
      pastedTextFileIds.has(file.file_id) ||
      (file.temp_file_id != null && pastedTextFileIds.has(file.temp_file_id)) ||
      isPastedTextFileMarked(file.file_id) ||
      isPastedTextFileMarked(file.temp_file_id),
    [pastedTextFileIds],
  );
  /** The chip's actions hide while a replacement upload or inline move is in flight, so the
   * same original cannot be acted on twice. */
  const { isActionPending } = pastedTextEdit;
  const isPasteActionPending = useCallback(
    (file: ExtendedFile) => isActionPending(file),
    [isActionPending],
  );

  const { submitMessage, submitPrompt, inviteNotice } = useSubmitMessage();
  /** Why the last send did not leave: one line under the composer, gone on the next edit. */
  const turnRefusal = useAtomValue(turnRefusalFamily(index));
  const setTurnRefusal = useSetAtom(turnRefusalFamily(index));
  const codeWorkspace = useCodeWorkspace(conversation, addedConvo);

  /** A turn whose start failed was never sent: its words go back into the box they came from. */
  useEffect(() => {
    if (turnRefusal?.text == null || turnRefusal.text.length === 0) {
      return;
    }
    if ((methods.getValues('text') ?? '').length > 0) {
      return;
    }
    methods.setValue('text', turnRefusal.text, { shouldDirty: true });
  }, [turnRefusal, methods]);

  /** Queued/steered sends carry their FULL submission context: explicit
   *  (possibly empty) overrides stop `ask` from vacuuming quotes or skill
   *  picks the user has staged in the composer for their NEXT message. */
  const sendNow = useCallback(
    (text: string, overrideFiles?: TMessage['files'], context?: QueuedMessageContext) =>
      submitMessage({
        text,
        overrideFiles,
        overrideQuotes: context?.quotes ?? [],
        overrideManualSkills: context?.manualSkills ?? [],
        overrideReasoning: context?.reasoningOverride ?? null,
        overrideClientRequestId: context?.clientRequestId,
        overrideRecoverySteerId: context?.recoverySteerId,
        overrideExpectedPredecessorCreatedAt: context?.expectedPredecessorCreatedAt,
        overrideQueuedMessageOrigin: context?.queuedMessageOrigin,
      }),
    [submitMessage],
  );
  const navigate = useNavigate();
  /** A queued message becomes the first message of a fresh chat through the same
   *  `prompt` + `submit` query contract that deep links already use. */
  const startQueuedInNewChat = useCallback(
    (text: string) => navigate(`/c/new?${new URLSearchParams({ prompt: text, submit: 'true' })}`),
    [navigate],
  );
  const { restoreReclaimedSteer, canRestoreToComposer } = useComposerRestore({
    index,
    conversationId,
    methods,
    files,
    setFiles,
    textAreaRef,
    /* Composer text is always a prompt: a waiting card is answered only on the card. */
    answerModeActive: false,
  });
  /* Surfaces outside the composer (a steer cancelled from the thread) re-home
     their words through the same guarded restore the queue rail gets as a
     prop. Published while this composer is mounted; a recovery that resolves
     after it has gone finds nothing and falls back to the queue. */
  const { publish: publishComposerRestore, publishRewake } = useComposerRestoreHost();
  useEffect(() => {
    publishComposerRestore(restoreReclaimedSteer);
    return () => publishComposerRestore(null);
  }, [publishComposerRestore, restoreReclaimedSteer]);
  const steering = useSteering({
    discardFiles,
    consumeDraft,
    addedConversation: addedConvo,
    index,
    conversationId,
    conversation,
    codeEnvironmentMode: codeWorkspace.mode,
    isSubmitting,
    answerModeActive: false,
    composerDisabled: isPreparingFromUrl,
    files,
    setFiles,
    filesLoading,
    sendNow,
    stopGenerating,
  });
  /* A steer retried from the thread can land in the queue after the run it
     belonged to has ended and spent its one-shot drain signal; the thread
     reaches the drain through the same host as the restore above. */
  const { rewakeDrain: steeringRewakeDrain } = steering;
  useEffect(() => {
    publishRewake(steeringRewakeDrain);
    return () => publishRewake(null);
  }, [publishRewake, steeringRewakeDrain]);

  /** Ctrl/Cmd+Enter selects the alternate; both interrupt chords use the same mode. */
  const handleDuringRunModifier = useCallback(
    (kind: 'other' | 'interrupt' | 'preempt') => {
      const text = methods.getValues('text');
      let consumed = false;
      if (kind === 'interrupt') {
        consumed = steering.interruptSteer(text);
      } else if (kind === 'preempt') {
        consumed = steering.interruptSteer(text);
      } else if (steering.effectiveAction !== 'queue') {
        consumed = steering.queueFromComposer(text);
      } else {
        consumed = steering.steerFromComposer(text);
      }
      if (consumed) {
        methods.reset();
      }
    },
    [methods, steering],
  );

  const handleKeyUp = useHandleKeyUp({
    index,
    textAreaRef,
  });
  const {
    isNotAppendable,
    handlePaste,
    handleKeyDown,
    handleCompositionStart,
    handleCompositionEnd,
  } = useTextarea({
    textAreaRef,
    submitButtonRef,
    setIsScrollable,
    /* Only picks the missing-key placeholder; preparation and answer holds live on the textarea. */
    disabled: disableInputs,
    placeholder,
    // Enter stays live during a run when it can steer/queue instead of send.
    allowSubmitWhileGenerating: steering.duringRunActive,
    onDuringRunModifier: steering.duringRunActive ? handleDuringRunModifier : undefined,
    enterToSend,
  });

  const submittableFileCount = files.size;
  const hasInlinePaste = useMemo(() => {
    if (filesLoading) return false;
    for (const file of files.values()) if (isInlineablePastedText(file)) return true;
    return false;
  }, [filesLoading, files]);

  /** Proposal edits finished with Done: they ride with the next send, or send alone. */
  const [proposalEdits, setProposalEdits] = useAtom(pendingProposalEditsByConvoId(conversationId));

  const { ref, ...registerProps } = methods.register('text', {
    required: submittableFileCount === 0 && proposalEdits.length === 0,
    onChange: useCallback(
      (e: React.ChangeEvent<HTMLTextAreaElement>) => {
        setTurnRefusal(null);
        methods.setValue('text', e.target.value, { shouldValidate: true });
      },
      [methods, setTurnRefusal],
    ),
  });

  const interfaceDirection = useDirection();
  /** An empty `dir="auto"` field resolves to LTR, which would park an RTL interface's placeholder on
   *  the wrong edge, so the empty field follows the interface until text gives it a direction. */
  const autoDirection = textValue ? 'auto' : interfaceDirection;
  const textDirection = chatDirection === 'auto' ? autoDirection : chatDirection;

  const composerItems = useComposerItems(conversationId, quotesEnabled);
  const attachTarget = useAttachTarget(conversation, disableInputs);
  const hasPromptsAccess = useHasAccess({
    permissionType: PermissionTypes.PROMPTS,
    permission: Permissions.USE,
  });
  const slashCommandEnabled = useRecoilValue(store.slashCommand);
  const atCommandEnabled = useRecoilValue(store.atCommand);
  const idleActions = useMemo(
    () => ({
      prompts: hasPromptsAccess && slashCommandEnabled,
      mentions: atCommandEnabled,
      attach: attachTarget.canAttach,
    }),
    [hasPromptsAccess, slashCommandEnabled, atCommandEnabled, attachTarget.canAttach],
  );
  const speechDisabled =
    !speechSettingsInitialized || disableInputs || isNotAppendable || isPreparingFromUrl;
  /** Dictated text is a prompt like typed text: a waiting card is answered only on the card. */
  const dictationAsk = useCallback<TAskFunction>(
    (props) => submitMessage({ text: props.text }),
    [submitMessage],
  );
  const sendOnRelease = useSendOnRelease();
  const dictation = useDictation({
    ask: dictationAsk,
    duringRunSubmit: steering.duringRunActive ? steering.submitDuringRun : undefined,
    methods,
    isSubmitting,
    filesLoading,
    disabled: speechDisabled,
    autoSendText,
    speechToText: SpeechToText,
    index,
    sendOnRelease,
    sttPrompt,
  });
  /** The waveform stands in for the placeholder until words arrive, and is
   *  then the only thing drawn on that line. */
  const listening = dictation.active && (textValue?.trim() ?? '') === '';
  const uploadingCount = useMemo(() => {
    let count = 0;
    for (const file of files.values()) {
      if (file.progress < 1 && !isInlineablePastedText(file)) {
        count++;
      }
    }
    return count;
  }, [files]);

  /* The abort is generation-scoped and inert until the start POST installs the
     epoch; assistants abort through their own path and need no epoch. */
  const canStop = steering.canControlGeneration || isAssistantsEndpoint(endpoint);

  /* Memoized for `memo(Bar)`: an inline element is a new identity every render,
     and this component re-renders on every keystroke. `Actions` reads the draft
     itself, so nothing here changes with it. */
  const actionSlot = useMemo(
    () => (
      <Actions
        submitButtonRef={submitButtonRef}
        isSubmitting={isSubmitting}
        answersAsk={false}
        hasEndpoint={!!endpoint}
        steering={steering}
        isNewConversation={isNewConversation}
        getText={() => methods.getValues('text')}
        onConsumed={consumeComposer}
        enterToSend={enterToSend}
        fileCount={submittableFileCount}
        hasInlinePaste={hasInlinePaste}
        sendDisabled={
          filesLoading ||
          isPreparingFromUrl ||
          disableInputs ||
          !target.ready ||
          routePending ||
          !codeWorkspace.canSubmit ||
          isNotAppendable
        }
        duringRunDisabled={filesLoading || isPreparingFromUrl}
        showStopButton={showStopButton}
        setShowStopButton={setShowStopButton}
        stop={stop}
        canStop={canStop}
        isPreparingFromUrl={isPreparingFromUrl}
      />
    ),
    [
      isSubmitting,
      endpoint,
      steering,
      isNewConversation,
      methods,
      consumeComposer,
      enterToSend,
      submittableFileCount,
      hasInlinePaste,
      filesLoading,
      isPreparingFromUrl,
      disableInputs,
      target.ready,
      routePending,
      codeWorkspace.canSubmit,
      isNotAppendable,
      showStopButton,
      setShowStopButton,
      stop,
      canStop,
    ],
  );

  const approvalSlot = useMemo(
    () => (
      <div className="flex items-center gap-1.5 empty:hidden">
        <Suspense fallback={null}>
          <CodeApprovalMenu
            conversation={conversation}
            addedConversation={addedConvo}
            codeEnvironmentMode={codeWorkspace.mode}
            setConversation={setConversation}
            disabled={disableInputs}
          />
        </Suspense>
      </div>
    ),
    [conversation, addedConvo, codeWorkspace.mode, setConversation, disableInputs],
  );

  const bottomClearance = composerClearance({
    isLandingPage,
    footerBelow,
    floating: centerFormOnLanding && !isSubmitting,
  });

  /** During-run steering or queueing (a run in flight or paused on a card, or a
   *  queued follow-up about to start), then an ordinary send: the same route
   *  for typed, dictated, and shortcut-bound submissions. */
  const selection = useSelection(index === 0 ? conversationId : null);
  /* A selected picture region goes with the prompt as a small picture too. */
  useRegionCrops(index === 0 ? conversationId : null, selection.attached, selection.live);
  const selectionQueryClient = useQueryClient();
  const setSelectionAttached = selection.setAttached;
  /** "Add selection to prompt": the block rides after the words, in the message itself. */
  const withSelection = useCallback(
    (text: string): string => {
      if (!selection.attached) {
        return text;
      }
      const messages = selectionQueryClient.getQueryData<TSelectionMessage[]>([
        QueryKeys.messages,
        conversationId,
      ]);
      return appendSelectionBlock(text, selectionBlock(selection.live, messages));
    },
    [selection.attached, selection.live, selectionQueryClient, conversationId],
  );

  const setPromptSent = useSetAtom(letibotPromptSentAtom);
  const [offlineHeld, setOfflineHeld] = useState(false);
  const online = useOnline();
  useEffect(() => {
    if (online) {
      setOfflineHeld(false);
    }
  }, [online]);
  const submitComposerText = useCallback(
    (data: { text: string }): false | void => {
      if (!target.ready || routePending) {
        return false;
      }
      /* Offline is certain when the browser says so: the message stays in the composer rather
         than leaving it for an error bubble. */
      if (!navigator.onLine) {
        setOfflineHeld(true);
        return false;
      }
      const edits = proposalEdits;
      const text = foldOperatorEdits(
        data.text ?? '',
        edits.map((edit) => edit.text),
      );
      const result = submitFromComposer(
        {
          steering,
          submitMessage: (message) => {
            const sent = submitMessage({ ...message, text: withSelection(message.text) });
            if (sent !== false) {
              clearAllDrafts(getPendingDraftId(index));
              setSelectionAttached(false);
              if (index === 0) {
                setPromptSent({ conversationId: conversationId ?? null, at: Date.now() });
              }
            }
            return sent;
          },
          reset: () => methods.reset(),
        },
        { ...data, text },
      );
      if (result !== false && edits.length > 0) {
        const sent = new Set(edits.map((edit) => edit.key));
        setProposalEdits((prev) => prev.filter((edit) => !sent.has(edit.key)));
      }
      return result;
    },
    [
      steering,
      submitMessage,
      methods,
      index,
      target.ready,
      routePending,
      proposalEdits,
      setProposalEdits,
      withSelection,
      setSelectionAttached,
      setPromptSent,
      conversationId,
    ],
  );

  /* Edits this composer already sent at once. The send itself can re-render and run the effect
     below again before the sent edit leaves the list; that run must not send it a second time. */
  const autoSent = useRef(new Set<string>());

  /** Done on a proposal sends it at once when nothing is typed or staged; otherwise the edit stays
   *  a chip and goes with the person's next send, as one message. */
  useEffect(() => {
    const due = proposalEdits.filter((edit) => edit.send && !autoSent.current.has(edit.key));
    if (due.length === 0) {
      return;
    }
    const typed = (methods.getValues('text') ?? '').trim() !== '';
    const staged = files.size > 0 || composerItems.some((item) => item.kind !== 'proposal');
    due.forEach((edit) => autoSent.current.add(edit.key));
    const sent =
      !typed && !staged && !isPreparingFromUrl ? submitComposerText({ text: '' }) : false;
    if (sent === false) {
      due.forEach((edit) => autoSent.current.delete(edit.key));
      setProposalEdits((prev) => prev.map((edit) => (edit.send ? { ...edit, send: false } : edit)));
    }
  }, [
    proposalEdits,
    methods,
    files,
    composerItems,
    isPreparingFromUrl,
    submitComposerText,
    setProposalEdits,
  ]);

  return (
    <ComposerFrame
      onSubmit={methods.handleSubmit((data) => {
        if (!isPreparingFromUrl && submitComposerText(data) !== false) {
          clearSettingsError();
        }
      })}
      direction={chatDirection}
      maximizeChatSpace={maximizeChatSpace}
      clearanceClassName={bottomClearance}
      focused={isTextAreaFocused}
      isTemporary={isTemporary}
      surfaceRef={composerBoxRef}
      onFocusDraft={focusTextArea}
      /* Primary composer owns the selection popup so split-view doesn't double it. */
      quote={index === 0 && quotesEnabled && <QuoteButton conversationId={conversationId} />}
      /* A letibot session's latest notice and its waiting cards sit pinned above the prompt, stacked,
         with the session's own state and context directly above the composer. All of them keep the
         message column's edges, so the stack reads as one column rather than bars of three widths. */
      dock={
        index === 0 ? (
          <>
            <AssistantDock conversationId={conversationId} />
            <MessageColumn>
              <OfflineNotice held={offlineHeld} />
            </MessageColumn>
            <MessageColumn>
              {/* One column; on a short screen one row, the pinned announcement and the notice
                  folded beside the card's line, and an opened card a sheet rising from it. */}
              <div data-testid="letibot-dock-row" className="relative flex min-w-0 flex-col">
                <LetibotAnnouncePill />
                <LetibotNoticeBanner
                  conversationId={conversationId}
                  endpoint={conversation?.endpoint}
                  model={conversation?.model}
                />
                <CardDockHost
                  conversationId={conversationId}
                  endpoint={conversation?.endpoint}
                  model={conversation?.model}
                  agentId={conversation?.agent_id}
                  generationActive={isSubmitting}
                  onFollow={startLetibotFollow}
                />
              </div>
            </MessageColumn>
            <MessageColumn>
              <LetibotStatusBar endpoint={conversation?.endpoint} model={conversation?.model} />
            </MessageColumn>
            <SelectionBar conversationId={conversationId} />
          </>
        ) : null
      }
      queue={
        steering.enabled && (
          <Queue
            steering={steering}
            conversationId={conversationId}
            onRestoreToComposer={restoreReclaimedSteer}
            canRestoreToComposer={canRestoreToComposer}
            onStartNewChat={startQueuedInNewChat}
          />
        )
      }
      contextRail={
        project || codeWorkspace.visible ? (
          <>
            {project ? <ProjectLandingChip project={project} /> : null}
            {codeWorkspace.visible ? (
              <div className="min-w-0">
                <Suspense fallback={null}>
                  <CodeWorkspaceMenu
                    setConversation={setConversation}
                    workspace={codeWorkspace}
                    disabled={disableInputs || isSubmitting}
                  />
                </Suspense>
              </div>
            ) : null}
          </>
        ) : undefined
      }
      popovers={
        <>
          <Suspense fallback={null}>
            <Mention
              index={index}
              popoverAtom={plusPopoverAtom}
              newConversation={generateConversation}
              textAreaRef={textAreaRef}
              commandChar="+"
              placeholder="com_ui_add_model_preset"
              includeAssistants={false}
            />
          </Suspense>
          {!socialEnabled && (
            <Suspense fallback={null}>
              <Mention
                index={index}
                popoverAtom={mentionPopoverAtom}
                newConversation={newConversation}
                textAreaRef={textAreaRef}
              />
            </Suspense>
          )}
          {socialEnabled && (
            <Suspense fallback={null}>
              <MentionInChat conversationId={conversationId} textAreaRef={textAreaRef} />
            </Suspense>
          )}
          <Suspense fallback={null}>
            <PromptsCommand index={index} textAreaRef={textAreaRef} submitPrompt={submitPrompt} />
          </Suspense>
          {!socialEnabled && (
            <Suspense fallback={null}>
              <PersonaMention conversationId={conversationId} textAreaRef={textAreaRef} />
            </Suspense>
          )}
          <Suspense fallback={null}>
            <SkillsCommand
              index={index}
              textAreaRef={textAreaRef}
              conversationId={conversationId}
              agentId={conversation?.agent_id}
            />
          </Suspense>
        </>
      }
      hints={
        <Hints
          index={index}
          enterToSend={enterToSend}
          hasText={(textValue?.trim() ?? '') !== ''}
          isSubmitting={isSubmitting}
          duringRunActive={steering.duringRunActive}
          canControlGeneration={steering.canControlGeneration}
          duringRunAction={steering.effectiveAction}
          /* A staged reasoning choice forces the message to queue, and the
           send-now chord then queues too; do not advertise it. */
          canSteer={steering.canSteer && steering.pendingReasoningOverride == null}
          answerModeActive={false}
          uploadingCount={uploadingCount}
          idleActions={idleActions}
        />
      }
    >
      <TextareaHeader addedConvo={addedConvo} setAddedConvo={setAddedConvo} />
      <Tray
        items={composerItems}
        focusComposer={focusTextArea}
        conversation={conversation}
        files={files}
        setFiles={setFiles}
        setFilesLoading={setFilesLoading}
        index={index}
        isPastedTextFile={isPastedTextFile}
        isPasteActionPending={isPasteActionPending}
        onEditPastedText={pastedTextEdit.openEditor}
        onMovePastedTextInline={pastedTextEdit.moveInline}
      />
      {index === 0 && <SelectionAttached conversationId={conversationId} />}
      <PastedTextDialog
        edit={pastedTextEdit.editing}
        onClose={pastedTextEdit.closeEditor}
        onSave={pastedTextEdit.saveEdit}
      />
      {endpoint && (
        <ComposerField
          textAreaRef={textAreaRef as React.MutableRefObject<HTMLTextAreaElement | null>}
          inputRef={ref}
          value={textValue ?? ''}
          listening={listening}
          dictationActive={dictation.active}
          locked={false}
          ariaLabel={localize('com_ui_message_input')}
          textareaProps={{
            ...registerProps,
            dir: textDirection,
            disabled: disableInputs || isNotAppendable || isPreparingFromUrl,
            onPaste: handlePaste,
            onKeyDown: handleKeyDown,
            onKeyUp: handleKeyUp,
            onCompositionStart: handleCompositionStart,
            onCompositionEnd: handleCompositionEnd,
            id: mainTextareaId,
            tabIndex: 0,
            'data-testid': 'text-input',
            onFocus: handleTextareaFocus,
            onBlur: handleTextareaBlur,
            'aria-describedby': cn(
              composerHintId(index),
              (codeWorkspace.state === 'choose' || codeWorkspace.state === 'missing') &&
                `code-workspace-hint-${index}`,
            ),
          }}
        />
      )}
      {target.failed && (
        <p role="alert" className="text-text-secondary px-5 pb-2 text-sm">
          {localize('com_ui_chat_target_failed')}{' '}
          <button type="button" className="underline" onClick={target.retry}>
            {localize('com_ui_retry')}
          </button>
        </p>
      )}
      {(isPreparingFromUrl || urlSettingsError) && (
        <p role="status" className="text-text-secondary px-5 pb-2 text-sm">
          {localize(urlSettingsError ? 'com_ui_url_settings_failed' : 'com_ui_sending')}
        </p>
      )}
      {inviteNotice.length > 0 && (
        <p role="status" className="text-text-secondary px-5 pb-2 text-sm">
          {localize('com_social_only_owner_can_invite', { 0: inviteNotice.join(', ') })}
        </p>
      )}
      {turnRefusal != null && (
        <p
          role="status"
          data-testid="turn-refusal"
          className="text-text-secondary px-5 pb-2 text-sm"
        >
          {turnRefusalSentence(turnRefusal, localize)}
        </p>
      )}
      {(codeWorkspace.state === 'choose' || codeWorkspace.state === 'missing') && (
        <p
          id={`code-workspace-hint-${index}`}
          role="status"
          className="text-text-secondary px-5 pb-2 text-sm"
        >
          {localize('com_error_code_workspace_required')}
        </p>
      )}
      {/* The composer is what keeps MCP connection and authorization state
          current wherever its ephemeral tools apply; the Agent Builder's
          tool library reads the same cache, so without this a server it
          lists reads as unknown and offers to connect instead of toggling. */}
      <BadgeRowProvider
        conversationId={conversationId}
        specName={conversation?.spec}
        isSubmitting={isSubmitting}
        observeToolAuthorization={showTools}
      >
        <Bar
          index={index}
          disabled={disableInputs}
          agentId={conversation?.agent_id}
          /* The RAW endpoint, not the effective type above: the attach
             destinations resolve the provider from its name, so a
             custom endpoint reduced to `custom` loses the uploads its
             provider actually takes (OpenRouter's video and audio).
             `endpointType` beside it carries the resolved type. */
          endpoint={conversation?.endpoint}
          endpointType={attachTarget.endpointType}
          endpointFileConfig={attachTarget.endpointFileConfig}
          useResponsesApi={attachTarget.useResponsesApi}
          conversationId={conversationId}
          conversation={conversation}
          files={files}
          setFiles={setFiles}
          setFilesLoading={setFilesLoading}
          canAttach={attachTarget.canAttach}
          anchorRef={composerBoxRef}
          showTools={showTools}
          isSubmitting={isSubmitting}
          showSpeech={SpeechToText}
          speechDisabled={speechDisabled}
          dictation={dictation}
          approvalSlot={approvalSlot}
          actionSlot={actionSlot}
          hasAddedConversation={addedConvo != null}
        />
        <Suspense fallback={null}>
          <ToolDialogs />
        </Suspense>
      </BadgeRowProvider>
      {TextToSpeech && (
        <PersonaVoice
          index={index}
          conversationId={isNewConversation ? null : conversationId}
          automaticPlayback={automaticPlayback ? <AutoPlayAudio index={index} /> : null}
        />
      )}
    </ComposerFrame>
  );
});
ChatForm.displayName = 'ChatForm';

/**
 * Wrapper that subscribes to ChatContext and passes stable individual values
 * to the memo'd ChatForm. This prevents ChatForm from re-rendering on every
 * streaming chunk: it only re-renders when the specific values it uses change.
 */
function ChatFormWrapper({
  index = 0,
  placeholder,
  project,
  routePending = false,
  isLandingPage,
  /** Defaults to the atom's own default (`atomWithLocalStorage('enterToSend',
   *  true)`) so call sites that predate this prop, mainly tests, keep their
   *  prior behavior without passing it explicitly. */
  enterToSend = true,
  /** Same reason, from `atomWithLocalStorage('autoSendText', -1)`. */
  autoSendText = -1,
  /** Same reason, from the `speechSettingsInitialized` atom's `false`. */
  speechSettingsInitialized = false,
  footerBelow,
  centerFormOnLanding,
}: {
  index?: number;
  placeholder?: string;
  project?: TChatProject;
  routePending?: boolean;
  enterToSend?: boolean;
  autoSendText?: number;
  speechSettingsInitialized?: boolean;
  isLandingPage: boolean;
  footerBelow: boolean;
  centerFormOnLanding: boolean;
}) {
  const {
    files,
    setFiles,
    conversation,
    setConversation,
    isSubmitting,
    setFilesLoading,
    newConversation,
    handleStopGenerating,
    stopGenerating,
  } = useChatContext();

  /**
   * Stabilize conversation reference: only update when rendering-relevant fields change,
   * not on every metadata update (e.g., title generation during streaming).
   */
  const hasMessages = (conversation?.messages?.length ?? 0) > 0;
  const stableConversation = useMemo(
    () => conversation,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      conversation?.conversationId,
      conversation?.endpoint,
      conversation?.endpointType,
      conversation?.agent_id,
      conversation?.assistant_id,
      conversation?.spec,
      conversation?.useResponsesApi,
      conversation?.model,
      conversation?.maxContextTokens,
      conversation?.codeApprovalMode,
      conversation?.codeEnvironmentMode,
      conversation?.codeWorkspaces,
      /** The composer's reasoning control reads its configured value off this
       *  object. Leaving these out held the old level on screen after a
       *  Parameters-panel edit, while the next send already used the new one. */
      conversation?.reasoning_effort,
      conversation?.effort,
      conversation?.thinkingLevel,
      conversation?.thinkingBudget,
      /** The attach picker resolves the upload route from it, and a Responses
       *  routing policy can send web-search turns to a different route. */
      conversation?.web_search,
      hasMessages,
    ],
  );

  /** Stabilize function refs so they never trigger ChatForm re-renders */
  const handleStopRef = useRef(handleStopGenerating);
  handleStopRef.current = handleStopGenerating;
  const stableHandleStop = useCallback(
    (e: React.MouseEvent<HTMLButtonElement>) => handleStopRef.current(e),
    [],
  );

  const newConvoRef = useRef(newConversation);
  newConvoRef.current = newConversation;
  const stableNewConversation: ConvoGenerator = useCallback(
    (...args: Parameters<ConvoGenerator>): ReturnType<ConvoGenerator> =>
      newConvoRef.current(...args),
    [],
  );

  const stopRef = useRef(stopGenerating);
  stopRef.current = stopGenerating;
  const stableStop = useCallback(() => {
    void stopRef.current();
  }, []);

  return (
    <ChatForm
      index={index}
      enterToSend={enterToSend}
      autoSendText={autoSendText}
      speechSettingsInitialized={speechSettingsInitialized}
      placeholder={placeholder}
      project={project}
      routePending={routePending}
      isLandingPage={isLandingPage}
      footerBelow={footerBelow}
      centerFormOnLanding={centerFormOnLanding}
      files={files}
      setFiles={setFiles}
      conversation={stableConversation}
      setConversation={setConversation}
      isSubmitting={isSubmitting}
      setFilesLoading={setFilesLoading}
      newConversation={stableNewConversation}
      handleStopGenerating={stableHandleStop}
      stopGenerating={stableStop}
    />
  );
}

ChatFormWrapper.displayName = 'ChatFormWrapper';

export default ChatFormWrapper;
