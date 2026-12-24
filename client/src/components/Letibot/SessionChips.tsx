import React, { useId, useState } from 'react';
import * as Ariakit from '@ariakit/react';
import { useQueryClient } from '@tanstack/react-query';
import { useAtomValue, useSetAtom } from 'jotai';
import { AlertTriangle, Check, ChevronDown, Users } from 'lucide-react';
import {
  Button,
  DropdownPopup,
  Skeleton,
  cn,
  disclosureChevronVariants,
  useToastContext,
} from '@librechat/client';
import type { ButtonProps } from '@librechat/client';
import { Check, ChevronDown, Ellipsis, Users } from 'lucide-react';
import {
  LETIBOT_ENDPOINT,
  LETIBOT_MODES,
  LETIBOT_PRIORITY_AUTO,
  LETIBOT_PRIORITY_WORDS,
  formatLetibotTokens,
  letibotModeLabel,
} from 'librechat-data-provider';
import type {
  LetibotModelOption,
  LetibotModelWhen,
  LetibotPrioritySet,
} from 'librechat-data-provider';
import type { ButtonProps } from '@librechat/client';
import type { ReactNode } from 'react';
import type { MenuItemProps } from '~/common';
import type { TranslationKeys } from '~/hooks';
import {
  letibotStatusKey,
  useLetibotModelsQuery,
  useLetibotStatusQuery,
  useSetLetibotModeMutation,
  useSwitchLetibotModelMutation,
} from '~/data-provider/Letibot/session';
import {
  refusalMessage,
  useRunLetibotVerbMutation,
  verbCommandLine,
  verbRefusal,
} from '~/data-provider/Letibot/verbs';
import type { MenuItemProps } from '~/common';
import { useLocalize } from '~/hooks';
import { useLetibotDrawer } from './drawerState';
import { cardRequestAtom } from '~/components/Chat/Messages/Content/Card/state';
import { letibotModeAtom, letibotModeKey } from './state';
import { useLocalize } from '~/hooks';

type Localize = ReturnType<typeof useLocalize>;

/** Whether the model menu has a list to show, is still reading it, or failed to. */
type MenuState = 'loading' | 'error' | 'ready';

/** A group's caption inside a dropdown. It is deliberately not a menu item: the arrow keys walk
 *  past it, and a screen reader reads it as the name of the group rather than as a choice. */
function MenuHeading({ children }: { children: ReactNode }) {
  return (
    <p
      role="presentation"
      data-testid="letibot-menu-heading"
      className="text-text-tertiary px-3 pt-2 pb-1 text-xs font-medium md:px-2.5"
    >
      {children}
    </p>
  );
}

const heading = (id: string, text: string): MenuItemProps => ({
  id,
  render: () => <MenuHeading>{text}</MenuHeading>,
});

/** One model row: its name, its context window in the quiet ink, and the tick when it runs. */
export function modelRow(options: {
  model: LetibotModelOption;
  current: boolean;
  disabled: boolean;
  onPick: (id: string) => void;
}): MenuItemProps {
  const { model, current, disabled, onPick } = options;
  const window = formatLetibotTokens(model.window);
  return {
    id: `letibot-llm-${model.id}`,
    disabled,
    ariaChecked: current,
    ariaRole: 'menuitemradio',
    ariaLabel: window === '' ? model.label : `${model.label}, ${window} context`,
    onClick: () => onPick(model.id),
    render: (props) => (
      <button type="button" {...props} data-testid={`letibot-llm-${model.id}`}>
        <span className="min-w-0 flex-1 truncate text-start">{model.label}</span>
        {window !== '' && (
          <span className="text-text-tertiary shrink-0 text-xs tabular-nums">{window}</span>
        )}
        <Check
          aria-hidden="true"
          className={cn('size-4 shrink-0', current ? 'text-text-primary' : 'opacity-0')}
        />
      </button>
    ),
  };
}

/** The model menu: self-hosted and cloud groups, then when a switch takes effect. */
export function modelMenuItems(options: {
  models: LetibotModelOption[];
  current: string;
  when: LetibotModelWhen;
  busy: boolean;
  state: MenuState;
  localize: Localize;
  onPick: (id: string) => void;
  onWhen: (when: LetibotModelWhen) => void;
  onRetry: () => void;
}): MenuItemProps[] {
  const { models, current, when, busy, state, localize, onPick, onWhen, onRetry } = options;

  if (state === 'loading') {
    return [{ id: 'letibot-llm-loading', label: localize('com_ui_loading'), disabled: true }];
  }
  if (state === 'error') {
    return [
      {
        id: 'letibot-llm-failed',
        label: localize('com_ui_letibot_models_failed'),
        disabled: true,
      },
      { id: 'letibot-llm-retry', label: localize('com_ui_retry'), onClick: onRetry },
    ];
  }

  const group = (hosting: LetibotModelOption['hosting']) =>
    models
      .filter((model) => model.hosting === hosting)
      .map((entry) =>
        modelRow({ model: entry, current: entry.id === current, disabled: busy, onPick }),
      );

  const self = group('self');
  const cloud = group('cloud');
  const items: MenuItemProps[] = [];
  if (self.length > 0) {
    items.push(heading('letibot-hosting-self', localize('com_ui_letibot_self_hosted')), ...self);
  }
  if (cloud.length > 0) {
    if (self.length > 0) {
      items.push({ separate: true });
    }
    items.push(heading('letibot-hosting-cloud', localize('com_ui_letibot_cloud')), ...cloud);
  }
  if (items.length === 0) {
    items.push({
      id: 'letibot-llm-none',
      label: localize('com_ui_letibot_models_empty'),
      disabled: true,
    });
  }

  items.push({ separate: true }, heading('letibot-apply', localize('com_ui_letibot_apply')));
  const whenRow = (value: LetibotModelWhen, label: string): MenuItemProps => ({
    id: `letibot-when-${value}`,
    label,
    icon: when === value ? <Check className="text-text-primary size-4" /> : undefined,
    ariaChecked: when === value,
    ariaRole: 'menuitemradio',
    /* The menu stays open on this pair: it chooses how the next pick applies, it is not the pick. */
    hideOnClick: false,
    disabled: busy,
    onClick: () => onWhen(value),
  });
  items.push(
    whenRow('now', localize('com_ui_letibot_apply_now')),
    whenRow('turn_end', localize('com_ui_letibot_apply_turn_end')),
  );
  return items;
}

/**
 * One mode row: its name, and under it what the daemon says that point lets through unasked. The
 * `about` line is the whole reason the menu reads the list from head-api rather than naming three
 * modes here: it is the daemon's own description of what a person is agreeing to.
 */
export function modeRow(options: {
  entry: LetibotModeOption;
  current: boolean;
  disabled: boolean;
  onPick: (mode: string) => void;
}): MenuItemProps {
  const { entry, current, disabled, onPick } = options;
  const label = letibotModeLabel(entry.mode);
  const about = entry.about.trim();
  return {
    id: `letibot-mode-${entry.mode}`,
    disabled,
    ariaChecked: current,
    ariaRole: 'menuitemradio',
    ariaLabel: about === '' ? label : `${label}: ${about}`,
    onClick: () => onPick(entry.mode),
    render: (props) => (
      <button type="button" {...props} data-testid={`letibot-mode-${entry.mode}`}>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5 text-start">
          <span className="truncate">{label}</span>
          {about !== '' && (
            <span className="text-text-secondary line-clamp-2 text-xs leading-snug">{about}</span>
          )}
        </span>
        <Check
          aria-hidden="true"
          className={cn('size-4 shrink-0', current ? 'text-text-primary' : 'opacity-0')}
        />
      </button>
    ),
  };
}

/**
 * The modes the session can stand at, read from head-api. Until the list arrives — or when it never
 * does — the fork's own three points are offered, so the chip is never a dead control.
 */
export function modeMenuItems(options: {
  modes: LetibotModeOption[];
  current?: string;
  busy: boolean;
  onPick: (mode: string) => void;
  /** A failed read says so above the fallback points, with its retry. */
  failed?: { localize: Localize; onRetry: () => void };
}): MenuItemProps[] {
  const { modes, current, busy, onPick, failed } = options;
  const list =
    modes.length > 0 ? modes : LETIBOT_MODES.map((entry) => ({ mode: entry.id, about: '' }));
  const rows = list.map((entry) =>
    modeRow({ entry, current: current === entry.mode, disabled: busy, onPick }),
  );
  if (failed == null) {
    return rows;
  }
  return [
    {
      id: 'letibot-mode-failed',
      label: failed.localize('com_ui_letibot_modes_failed'),
      disabled: true,
    },
    { id: 'letibot-mode-retry', label: failed.localize('com_ui_retry'), onClick: failed.onRetry },
    { separate: true },
    ...rows,
  ];
}

/** The label for one of the three words `/priority` takes. */
const PRIORITY_LABEL_KEY: Record<LetibotPrioritySet, TranslationKeys> = {
  auto: 'com_ui_letibot_priority_auto',
  interactive: 'com_ui_letibot_priority_interactive',
  background: 'com_ui_letibot_priority_background',
};

export const priorityLabel = (localize: Localize, word: LetibotPrioritySet): string =>
  localize(PRIORITY_LABEL_KEY[word]);

/**
 * The three words a person can set this session's place in the queue to. `auto` is the daemon's own
 * rule — front of the queue while a head reports a person looking — and the other two override it.
 * The tick sits on the word the session reads back, never on the word just clicked: the session's
 * answer is what is true, and a pick the daemon refused would otherwise keep its tick.
 */
export function priorityMenuItems(options: {
  current: LetibotPrioritySet;
  busy: boolean;
  localize: Localize;
  onPick: (word: LetibotPrioritySet) => void;
}): MenuItemProps[] {
  const { current, busy, localize, onPick } = options;
  return LETIBOT_PRIORITY_WORDS.map((word) => ({
    id: `letibot-priority-${word}`,
    label: priorityLabel(localize, word),
    icon: current === word ? <Check className="text-text-primary size-4" /> : undefined,
    ariaChecked: current === word,
    ariaRole: 'menuitemradio',
    disabled: busy,
    onClick: () => onPick(word),
  }));
}

/**
 * The session's place in the queue, read from the same status read the status bar uses, and the one
 * way to change it: the `/priority` verb. Nothing is remembered locally — the status read is the
 * word's only source, so a session set from another head shows the same word here.
 */
function useLetibotPriority({ endpoint, model }: { endpoint: string; model: string }) {
  const localize = useLocalize();
  const { showToast } = useToastContext();
  const queryClient = useQueryClient();
  const status = useLetibotStatusQuery(endpoint, model);
  const runVerb = useRunLetibotVerbMutation();
  const priority = status.data?.priority ?? LETIBOT_PRIORITY_AUTO;

  const pick = (word: LetibotPrioritySet) => {
    runVerb.mutate(
      { endpoint, model, line: verbCommandLine('priority', word) },
      {
        onSuccess: (answer) => {
          if (!answer.ok) {
            /* A word the daemon did not take: its own sentence is the answer, and nothing changed. */
            showToast({
              message:
                answer.text.trim() === ''
                  ? localize('com_ui_letibot_priority_failed')
                  : answer.text,
              status: 'error',
            });
            return;
          }
          void queryClient.invalidateQueries(letibotStatusKey(endpoint, model));
          showToast({
            message: localize('com_ui_letibot_priority_set', {
              priority: priorityLabel(localize, word),
            }),
            status: 'success',
          });
        },
        onError: (error) =>
          showToast({
            message: refusalMessage(verbRefusal(error)),
            status: 'error',
          }),
      },
    );
  };

  return { set: priority.set, effective: priority.effective, picking: runVerb.isLoading, pick };
}

function useSessionControls({
  endpoint,
  model,
  conversationId,
  isSubmitting,
  enabled = true,
}: {
  endpoint: string;
  model: string;
  conversationId?: string | null;
  isSubmitting: boolean;
  /** A menu that may be asked for a chat that is not a session must not ask head-api for one. */
  enabled?: boolean;
}) {
  const localize = useLocalize();
  const { showToast } = useToastContext();
  const models = useLetibotModelsQuery(endpoint, model, enabled);
  const modes = useLetibotModesQuery(endpoint, model, enabled);
  const switchModel = useSwitchLetibotModelMutation(endpoint, model);
  const setMode = useSetLetibotModeMutation(endpoint, model);
  const modeChoices = useAtomValue(letibotModeAtom);
  const setModeChoices = useSetAtom(letibotModeAtom);
  const askForCard = useSetAtom(cardRequestAtom);

  /** Until the user touches it, a switch waits for the turn end only while a turn is running. */
  const [askedWhen, setAskedWhen] = useState<LetibotModelWhen | null>(null);
  const when: LetibotModelWhen = askedWhen ?? (isSubmitting ? 'turn_end' : 'now');

  const current = models.data?.current ?? '';
  const list = models.data?.models ?? [];
  /** head-api names a model by its id; the chip and the toast read the label it came with. */
  const labelOf = (id: string) => list.find((entry) => entry.id === id)?.label ?? id;
  const modeList = modes.data?.modes ?? [];
  /** Where the session stands: what head-api recorded, and what this chat last set it to. */
  const mode = modes.data?.current || modeChoices[letibotModeKey(endpoint, model)];
  let state: MenuState = 'ready';
  if (models.isLoading) {
    state = 'loading';
  } else if (models.isError) {
    state = 'error';
  }
  /** What the mode chip can say about the point the session stands at. */
  let modeState: MenuState = 'ready';
  if (modes.isLoading) {
    modeState = 'loading';
  } else if (modes.isError) {
    modeState = 'error';
  }

  const pickModel = (llm: string) => {
    if (llm === current) {
      return;
    }
    switchModel.mutate(
      { endpoint, model, llm, when },
      {
        onSuccess: (answer) =>
          showToast({
            message: localize(
              answer.applies === 'now'
                ? 'com_ui_letibot_model_switched_now'
                : 'com_ui_letibot_model_switched_turn_end',
              { model: labelOf(answer.current) },
            ),
            status: 'success',
          }),
        /* A refusal is shown in head-api's own sentence: it is the daemon that knows why the pick
         * did not go through, and a person cannot act on "the switch failed". */
        onError: (error) => {
          const refusal = letibotRefusal(error, localize('com_ui_letibot_model_switch_failed'));
          showToast({
            message:
              refusal.code === 'window_too_small'
                ? `${refusal.sentence}\n${localize('com_ui_letibot_model_window_too_small')}`
                : refusal.sentence,
            status: 'error',
          });
        },
      },
    );
  };

  const pickMode = (next: string) => {
    setMode.mutate(
      { endpoint, model, mode: next },
      {
        onSuccess: (outcome) => {
          if (!outcome.set) {
            /* The consent card is the act that sets the mode: show it, and move the pointer there.
             * Nothing here answers it: consent is given on the card, by a person, or not at all. */
            if (conversationId) {
              askForCard({
                conversationId,
                at: Date.now(),
                reqId: outcome.pendingCard,
                kind: 'permission',
                title: '',
                body: '',
              });
            }
            showToast({
              message: localize('com_ui_letibot_mode_confirm_card'),
              status: 'warning',
            });
            return;
          }
          setModeChoices((previous) => ({
            ...previous,
            [letibotModeKey(endpoint, model)]: next,
          }));
          showToast({
            message: localize('com_ui_letibot_mode_set', { mode: letibotModeLabel(next) }),
            status: 'success',
          });
        },
        onError: (error) =>
          showToast({
            message: letibotRefusal(error, localize('com_ui_letibot_mode_failed')).sentence,
            status: 'error',
          }),
      },
    );
  };

  return {
    localize,
    state,
    modeState,
    current,
    labelOf,
    mode,
    modeList,
    when,
    switching: switchModel.isLoading,
    settingMode: setMode.isLoading,
    list,
    pickModel,
    pickMode,
    setWhen: setAskedWhen,
    retry: () => void models.refetch(),
    retryModes: () => void modes.refetch(),
  };
}

export type LetibotSessionControls = ReturnType<typeof useSessionControls>;

/**
 * The session's rows as one list: the LLMs, then the permission points. This is what the phone's
 * single overflow menu shows, so the pair has one way in and the desktop chips hold the same rows.
 */
export function sessionMenuItems(controls: LetibotSessionControls): MenuItemProps[] {
  const models = modelMenuItems({
    models: controls.list,
    current: controls.current,
    when: controls.when,
    busy: controls.switching,
    state: controls.state,
    localize: controls.localize,
    onPick: controls.pickModel,
    onWhen: controls.setWhen,
    onRetry: controls.retry,
  });
  const modes = modeMenuItems({
    modes: controls.modeList,
    current: controls.mode,
    busy: controls.settingMode,
    onPick: controls.pickMode,
    failed:
      controls.modeState === 'error' && !controls.mode
        ? { localize: controls.localize, onRetry: controls.retryModes }
        : undefined,
  });
  return [...models, { separate: true }, ...modes];
}

/**
 * The same rows for a menu that already exists: the phone header's single overflow. A chat that is
 * not a letibot session gets nothing, so the overflow keeps its own contents and no second button
 * of dots appears beside it.
 */
export function useLetibotSessionMenu({
  endpoint,
  model,
  conversationId,
  isSubmitting = false,
}: {
  endpoint?: string | null;
  model?: string | null;
  conversationId?: string | null;
  isSubmitting?: boolean;
}): { show: boolean; items: MenuItemProps[] } {
  const isSession = endpoint === LETIBOT_ENDPOINT && model != null && model !== '';
  const controls = useSessionControls({
    endpoint: endpoint ?? '',
    model: model ?? '',
    conversationId,
    isSubmitting,
    enabled: isSession,
  });
  if (!isSession) {
    return { show: false, items: [] };
  }
  return { show: true, items: sessionMenuItems(controls) };
}

/**
 * What a chip shows: the value the session stands at, a quiet placeholder while the first read is in
 * flight, or a warning with the chip's own name when the read failed. A failure's sentence goes to
 * the tooltip, the accessible name and the menu, never into the chip's text.
 */
export type ChipDisplay =
  | { kind: 'value'; text: string }
  | { kind: 'loading' }
  | { kind: 'error'; word: string; sentence: string };

export function chipDisplay(options: {
  value: string;
  state: MenuState;
  word: string;
  failedSentence: string;
}): ChipDisplay {
  const { value, state, word, failedSentence } = options;
  if (value !== '') {
    return { kind: 'value', text: value };
  }
  if (state === 'error') {
    return { kind: 'error', word, sentence: failedSentence };
  }
  return { kind: 'loading' };
}

/** The chip's accessible name: its own word, then what it stands at or why it cannot say. */
export function chipAria(localize: Localize, word: string, display: ChipDisplay): string {
  if (display.kind === 'value') {
    return `${word}: ${display.text}`;
  }
  if (display.kind === 'error') {
    return `${word}: ${display.sentence}`;
  }
  return `${word}: ${localize('com_ui_loading')}`;
}

/** The chip's box: the header's outline control, a truncated value and a chevron. It forwards its
 *  ref so `Ariakit.MenuButton` can anchor the menu to it. */
const ChipButton = React.forwardRef<
  HTMLButtonElement,
  {
    label: string;
    display: ChipDisplay;
    open: boolean;
    busy: boolean;
    testId: string;
  } & ButtonProps
>(({ label, display, open, busy, testId, className, ...props }, ref) => (
  <Button
    ref={ref}
    {...props}
    size="sm"
    variant="header-action"
    aria-label={label}
    aria-expanded={open}
    aria-busy={busy || display.kind === 'loading' || undefined}
    title={display.kind === 'error' ? display.sentence : undefined}
    data-testid={testId}
    data-state={display.kind}
    className={cn('max-w-44 min-w-0', className)}
  >
    {display.kind === 'value' && <span className="truncate">{display.text}</span>}
    {display.kind === 'loading' && (
      <Skeleton aria-hidden="true" className="h-3.5 w-14 shrink-0 rounded" />
    )}
    {display.kind === 'error' && (
      <>
        <AlertTriangle
          aria-hidden="true"
          data-testid={`${testId}-warning`}
          className="icon-sm text-status-warning me-1.5 shrink-0"
        />
        <span className="text-text-secondary truncate">{display.word}</span>
      </>
    )}
    <ChevronDown className={cn(disclosureChevronVariants({ expanded: open }), 'icon-sm ms-1.5')} />
  </Button>
));

ChipButton.displayName = 'ChipButton';

/** The drawer's chip: the header's outline control with a people icon and its count, no chevron —
 *  it opens a panel, not a menu, and its `aria-expanded` says whether that panel is open. */
const DrawerButton = React.forwardRef<
  HTMLButtonElement,
  { label: string; value: string; open: boolean; testId: string } & ButtonProps
>(({ label, value, open, testId, className, ...props }, ref) => (
  <Button
    ref={ref}
    {...props}
    size="sm"
    variant="header-action"
    aria-label={label}
    aria-expanded={open}
    data-testid={testId}
    className={cn('max-w-44 min-w-0', className)}
  >
    <Users className="icon-sm shrink-0" aria-hidden="true" />
    <span className="truncate">{value}</span>
  </Button>
));

DrawerButton.displayName = 'DrawerButton';

/**
 * What a letibot chat runs: the LLM behind the session, and the mode it is allowed to work in. In
 * LibreChat the conversation's model is the session itself, so these two say what the model picker
 * beside them cannot. On a phone the header already has one overflow menu, and these rows go into
 * it (`sessionMenuItems`) rather than standing beside it as a second button of their own.
 */
export default function LetibotSessionChips({
  endpoint,
  model,
  conversationId,
  isSubmitting = false,
  isSmallScreen = false,
}: {
  endpoint?: string | null;
  model?: string | null;
  conversationId?: string | null;
  /** A turn in flight makes a model switch wait for the turn end unless the user says otherwise. */
  isSubmitting?: boolean;
  isSmallScreen?: boolean;
}) {
  if (isSmallScreen || endpoint !== LETIBOT_ENDPOINT || model == null || model === '') {
    return null;
  }
  return (
    <SessionChips
      endpoint={endpoint}
      model={model}
      conversationId={conversationId}
      isSubmitting={isSubmitting}
    />
  );
}

/** The chip that opens the session drawer: the subagents' count while there is one, else the word. */
export function drawerChipLabel(
  localize: Localize,
  count: number | null,
): { label: string; value: string } {
  if (count == null) {
    return {
      label: localize('com_ui_letibot_drawer_open'),
      value: localize('com_ui_letibot_tab_subagents'),
    };
  }
  const value = localize('com_ui_letibot_tab_subagents_count', { count });
  return { label: `${localize('com_ui_letibot_drawer_open')}: ${value}`, value };
}

function SessionChips({
  endpoint,
  model,
  conversationId,
  isSubmitting,
}: {
  endpoint: string;
  model: string;
  conversationId?: string | null;
  isSubmitting: boolean;
}) {
  const controls = useSessionControls({ endpoint, model, conversationId, isSubmitting });
  const priority = useLetibotPriority({ endpoint, model });
  const { localize, state, current, labelOf, mode, when, switching, settingMode, list } = controls;
  const modelMenuId = useId();
  const modeMenuId = useId();
  const priorityMenuId = useId();
  const sessionMenuId = useId();
  const [openMenu, setOpenMenu] = useState<'model' | 'mode' | 'priority' | 'session' | null>(null);

  const modelWord = localize('com_ui_model');
  const modeWord = localize('com_ui_mode');
  const modelDisplay = chipDisplay({
    value: labelOf(current),
    state,
    word: modelWord,
    failedSentence: localize('com_ui_letibot_models_failed'),
  });
  const modeDisplay = chipDisplay({
    value: mode ? letibotModeLabel(mode) : '',
    state: modeState,
    word: modeWord,
    failedSentence: localize('com_ui_letibot_modes_failed'),
  });
  const modelAria = chipAria(localize, modelWord, modelDisplay);
  const modeAria = chipAria(localize, modeWord, modeDisplay);

  const models = modelMenuItems({
    models: list,
    current,
    when,
    busy: switching,
    state,
    localize,
    onPick: controls.pickModel,
    onWhen: controls.setWhen,
    onRetry: controls.retry,
  });
  const modes = modeMenuItems({
    modes: modeList,
    current: mode,
    busy: settingMode,
    onPick: controls.pickMode,
    failed: modeDisplay.kind === 'error' ? { localize, onRetry: controls.retryModes } : undefined,
  });
  const chip = drawerChipLabel(localize, drawer.count);

  if (isSmallScreen) {
    const sessionLabel = localize('com_ui_letibot_session_controls');
    const drawerItem: MenuItemProps = {
      id: 'letibot-drawer-open',
      label: chip.value,
      icon: <Users className="text-text-secondary size-4" aria-hidden="true" />,
      onClick: () => {
        /* The sheet is a modal dialog: mounting it while the menu popover is still there leaves the
           menu painted over the chat until focus settles. Let the menu close first. */
        setOpenMenu(null);
        requestAnimationFrame(() => drawer.openDrawer('subagents'));
      },
    };
    return (
      <DropdownPopup
        portal
        menuId={sessionMenuId}
        focusLoop
        unmountOnHide
        minWidth="15rem"
        isOpen={openMenu === 'session'}
        setIsOpen={(open) => setOpenMenu(open ? 'session' : null)}
        items={[...models, { separate: true }, ...modes, { separate: true }, ...priorities]}
        trigger={
          <TooltipAnchor
            description={sessionLabel}
            render={
              <Ariakit.MenuButton
                aria-label={sessionLabel}
                aria-expanded={openMenu === 'session'}
                data-testid="letibot-session-menu"
                render={<Button size="icon" variant="header-action" className="size-9 shrink-0" />}
              >
                <Ellipsis className="icon-md" aria-hidden="true" />
              </Ariakit.MenuButton>
            }
          />
        }
      />
    );
  }

  return (
    <>
      {/* One entry point for the session drawer: the chip beside the model and mode chips. */}
      <DrawerButton
        testId="letibot-drawer-open"
        label={chip.label}
        value={chip.value}
        open={drawer.open}
        onClick={() => (drawer.open ? drawer.close() : drawer.openDrawer('subagents'))}
      />
      <DropdownPopup
        portal
        menuId={modelMenuId}
        focusLoop
        unmountOnHide
        minWidth="16rem"
        isOpen={openMenu === 'model'}
        setIsOpen={(open) => setOpenMenu(open ? 'model' : null)}
        items={models}
        trigger={
          <Ariakit.MenuButton
            render={
              <ChipButton
                testId="letibot-model-chip"
                label={modelAria}
                display={modelDisplay}
                open={openMenu === 'model'}
                busy={state === 'loading' || switching}
              />
            }
          />
        }
      />
      <DropdownPopup
        portal
        menuId={modeMenuId}
        focusLoop
        unmountOnHide
        minWidth="14rem"
        isOpen={openMenu === 'mode'}
        setIsOpen={(open) => setOpenMenu(open ? 'mode' : null)}
        items={modes}
        trigger={
          <Ariakit.MenuButton
            render={
              <ChipButton
                testId="letibot-mode-chip"
                label={modeAria}
                display={modeDisplay}
                open={openMenu === 'mode'}
                busy={settingMode}
              />
            }
          />
        }
      />
      {/* Where the session's calls sit in the queue: front while a person watches, or forced one way
          or the other. It is a third chip rather than a line in the mode menu because the mode says
          what the session may do and this says how soon it does it. */}
      <DropdownPopup
        portal
        menuId={priorityMenuId}
        focusLoop
        unmountOnHide
        minWidth="14rem"
        isOpen={openMenu === 'priority'}
        setIsOpen={(open) => setOpenMenu(open ? 'priority' : null)}
        items={priorities}
        trigger={
          <Ariakit.MenuButton
            render={
              <ChipButton
                testId="letibot-priority-chip"
                label={priorityAria}
                display={{ kind: 'value', text: priorityText }}
                open={openMenu === 'priority'}
                busy={priority.picking}
              />
            }
          />
        }
      />
    </>
  );
}
