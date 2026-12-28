import React, { useId, useLayoutEffect, useRef, useState } from 'react';
import * as Ariakit from '@ariakit/react';
import { useQueryClient } from '@tanstack/react-query';
import { useAtomValue, useSetAtom } from 'jotai';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  Cpu,
  Gauge,
  MoreHorizontal,
  ShieldCheck,
  Users,
} from 'lucide-react';
import {
  Button,
  DropdownPopup,
  Skeleton,
  cn,
  disclosureChevronVariants,
  useToastContext,
} from '@librechat/client';
import {
  LETIBOT_ENDPOINT,
  LETIBOT_MODES,
  LETIBOT_PRIORITY_AUTO,
  LETIBOT_PRIORITY_WORDS,
  letibotModeLabel,
} from 'librechat-data-provider';
import type {
  LetibotModeOption,
  LetibotModelWhen,
  LetibotPrioritySet,
} from 'librechat-data-provider';
import type { ButtonProps } from '@librechat/client';
import type { CSSProperties, ReactNode } from 'react';
import type { MenuItemProps } from '~/common';
import type { TranslationKeys } from '~/hooks';
import {
  letibotRefusal,
  letibotStatusKey,
  useLetibotModesQuery,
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
import { useLetibotDrawer } from './drawerState';
import { cardRequestAtom } from '~/components/Chat/Messages/Content/Card/state';
import { letibotModeAtom, letibotModeKey } from './state';
import { ModelPickerPopover, ModelPickerSheet, useFinePointer } from './ModelPicker';
import { rememberRecentModel } from './modelPicker';
import { useLocalize } from '~/hooks';

type Localize = ReturnType<typeof useLocalize>;

/** Whether the model menu has a list to show, is still reading it, or failed to. */
type MenuState = 'loading' | 'error' | 'ready';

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
        {/* The tick leads, as on the priority and tool detail rows, and the description wraps in
            full: it is what a person agrees to, so it is never cut. */}
        <Check
          aria-hidden="true"
          className={cn('size-4 shrink-0 self-start', current ? 'text-text-primary' : 'opacity-0')}
        />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5 text-start">
          <span className="truncate">{label}</span>
          {about !== '' && (
            <span
              data-testid={`letibot-mode-${entry.mode}-about`}
              className="text-text-secondary text-xs leading-snug break-words whitespace-normal"
            >
              {about}
            </span>
          )}
        </span>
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
 * rule, and the other two override it. The tick sits on the word the session reads back, never on
 * the word just clicked, so a pick the daemon refused does not keep its tick.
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
 * The session's place in the queue, read from the status read the status bar uses, and changed
 * only through the `/priority` verb. Nothing is kept locally, so a word set from another head shows.
 */
function useLetibotPriority({
  endpoint,
  model,
  enabled = true,
}: {
  endpoint: string;
  model: string;
  enabled?: boolean;
}) {
  const localize = useLocalize();
  const { showToast } = useToastContext();
  const queryClient = useQueryClient();
  const status = useLetibotStatusQuery(endpoint, model, enabled);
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

export function useSessionControls({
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
        onSuccess: (answer) => {
          rememberRecentModel(llm);
          showToast({
            message: localize(
              answer.applies === 'now'
                ? 'com_ui_letibot_model_switched_now'
                : 'com_ui_letibot_model_switched_turn_end',
              { model: labelOf(answer.current) },
            ),
            status: 'success',
          });
        },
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
export function sessionMenuItems(
  controls: LetibotSessionControls,
  openPicker: () => void,
): MenuItemProps[] {
  return [sessionModelRow(controls, openPicker), { separate: true }, ...sessionModeRows(controls)];
}

/** The same rows by kind, for a menu that groups them: the phone overflow opens modes and
 *  priorities as sections of their own rather than listing every row at the top. */
export type LetibotSessionMenuGroups = {
  drawer: MenuItemProps;
  model: MenuItemProps;
  modes: MenuItemProps[];
  modeValue: string;
  priorities: MenuItemProps[];
  priorityValue: string;
};

/** One row that names the model and opens the picker: the list itself would be a long scroll. */
export function sessionModelRow(
  controls: LetibotSessionControls,
  openPicker: () => void,
): MenuItemProps {
  const { localize } = controls;
  const value =
    controls.state === 'error'
      ? localize('com_ui_letibot_models_failed')
      : controls.labelOf(controls.current) || localize('com_ui_loading');
  return {
    id: 'letibot-model-open',
    label: `${localize('com_ui_model')}: ${value}`,
    ariaLabel: `${localize('com_ui_model')}: ${value}`,
    onClick: () => requestAnimationFrame(openPicker),
    render: (props) => (
      <button type="button" {...props} data-testid="letibot-model-open">
        <Cpu aria-hidden="true" className="text-text-secondary size-4 shrink-0" />
        <span className="min-w-0 flex-1 text-start break-words">
          {localize('com_ui_model')}: {value}
        </span>
      </button>
    ),
  };
}

export function sessionModeRows(controls: LetibotSessionControls): MenuItemProps[] {
  return modeMenuItems({
    modes: controls.modeList,
    current: controls.mode,
    busy: controls.settingMode,
    onPick: controls.pickMode,
    failed:
      controls.modeState === 'error' && !controls.mode
        ? { localize: controls.localize, onRetry: controls.retryModes }
        : undefined,
  });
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
}): {
  show: boolean;
  items: MenuItemProps[];
  groups: LetibotSessionMenuGroups | null;
  picker: ReactNode;
} {
  const isSession = endpoint === LETIBOT_ENDPOINT && model != null && model !== '';
  const [pickerOpen, setPickerOpen] = useState(false);
  const finePointer = useFinePointer();
  const controls = useSessionControls({
    endpoint: endpoint ?? '',
    model: model ?? '',
    conversationId,
    isSubmitting,
    enabled: isSession,
  });
  const priority = useLetibotPriority({
    endpoint: endpoint ?? '',
    model: model ?? '',
    enabled: isSession,
  });
  const drawer = useLetibotDrawer(endpoint, model);
  if (!isSession) {
    return { show: false, items: [], groups: null, picker: null };
  }
  const priorities = priorityMenuItems({
    current: priority.set,
    busy: priority.picking,
    localize: controls.localize,
    onPick: priority.pick,
  });
  const chip = drawerChipLabel(controls.localize, drawer.count);
  const drawerItem: MenuItemProps = {
    id: 'letibot-drawer-open',
    label: chip.value,
    icon: <Users className="text-text-secondary size-4" aria-hidden="true" />,
    onClick: () => {
      /* The sheet is a modal dialog: mounting it while the menu popover is still there leaves the
         menu painted over the chat until focus settles. Let the menu close first. */
      requestAnimationFrame(() => drawer.openDrawer('subagents'));
    },
  };
  const openPicker = () => setPickerOpen(true);
  return {
    show: true,
    items: [
      drawerItem,
      { separate: true },
      ...sessionMenuItems(controls, openPicker),
      { separate: true },
      ...priorities,
    ],
    groups: {
      drawer: drawerItem,
      model: sessionModelRow(controls, openPicker),
      modes: sessionModeRows(controls),
      modeValue: controls.mode ? letibotModeLabel(controls.mode) : '',
      priorities,
      priorityValue: priorityLabel(controls.localize, priority.set),
    },
    picker: (
      <ModelPickerSheet
        open={pickerOpen}
        onClose={() => setPickerOpen(false)}
        label={controls.localize('com_ui_model')}
        models={controls.list}
        current={controls.current}
        state={controls.state}
        busy={controls.switching}
        when={controls.when}
        onPick={(id) => {
          setPickerOpen(false);
          controls.pickModel(id);
        }}
        onWhen={controls.setWhen}
        onRetry={controls.retry}
        autoFocusSearch={finePointer}
      />
    ),
  };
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
    /** What the chip is about, so a short value still says which control it is. */
    icon?: ReactNode;
  } & ButtonProps
>(({ label, display, open, busy, testId, icon, title, className, ...props }, ref) => (
  <Button
    ref={ref}
    {...props}
    size="sm"
    variant="header-action"
    aria-label={label}
    aria-expanded={open}
    aria-busy={busy || display.kind === 'loading' || undefined}
    title={display.kind === 'error' ? display.sentence : title}
    data-testid={testId}
    data-state={display.kind}
    className={cn('max-w-60 min-w-0 shrink-0', className)}
  >
    {display.kind !== 'error' && icon}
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
    className={cn('max-w-44 min-w-0 shrink-0', className)}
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

/** The model chip's text: a provider's path prefix (`deepseek41/`) names the door, not the model, so
 *  the chip says the last segment and the full label goes to the tooltip and the accessible name. */
export function shortModelLabel(label: string): string {
  const cut = label.lastIndexOf('/');
  const tail = cut >= 0 ? label.slice(cut + 1).trim() : label.trim();
  return tail === '' ? label : tail;
}

/** The chips in the order they give way: the last one goes into the more menu first. */
export const CHIP_ORDER = ['model', 'mode', 'drawer', 'priority'] as const;
export type ChipKey = (typeof CHIP_ORDER)[number];

/**
 * How many chips, in `CHIP_ORDER`, fit in `available` pixels at their natural widths, leaving room
 * for the more button whenever one is left out. An unmeasured row (0) shows them all: the first
 * paint must not hide a control on a guess.
 */
export function fitChips(
  widths: number[],
  available: number,
  gap: number,
  moreWidth: number,
): number {
  if (available <= 0 || widths.length === 0) {
    return widths.length;
  }
  const total = widths.reduce((sum, w) => sum + w, 0) + gap * (widths.length - 1);
  if (total <= available) {
    return widths.length;
  }
  let used = 0;
  let count = 0;
  for (const width of widths) {
    const next = used + (count > 0 ? gap : 0) + width;
    if (next + gap + moreWidth > available) {
      break;
    }
    used = next;
    count += 1;
  }
  return count;
}

/** The gap between chips, `gap-2`, in CSS pixels at the default rem. */
const CHIP_GAP = 8;

/**
 * Measures the row and an invisible copy of every chip, and says how many chips fit. The copy is
 * what keeps a chip that went into the more menu measurable: a hidden chip has no width to read.
 */
function useChipFit(count: number) {
  const row = useRef<HTMLDivElement>(null);
  const ghost = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState(count);
  /* Every chip side by side: the row asks the header for this much and gives it back as it folds. */
  const [natural, setNatural] = useState(0);

  useLayoutEffect(() => {
    const rowNode = row.current;
    const ghostNode = ghost.current;
    if (rowNode == null || ghostNode == null) {
      return;
    }
    const measure = () => {
      const parts = Array.from(ghostNode.children) as HTMLElement[];
      const widths = parts.slice(0, count).map((el) => Math.ceil(el.getBoundingClientRect().width));
      const more = parts[count] ? Math.ceil(parts[count].getBoundingClientRect().width) : 0;
      const gap = parseFloat(getComputedStyle(rowNode).columnGap) || CHIP_GAP;
      const next = fitChips(widths, Math.floor(rowNode.getBoundingClientRect().width), gap, more);
      setFit((prev) => (prev === next ? prev : next));
      const all = widths.reduce((sum, w) => sum + w, 0) + gap * Math.max(0, widths.length - 1);
      setNatural((prev) => (prev === all ? prev : all));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') {
      return;
    }
    const observer = new ResizeObserver(measure);
    observer.observe(rowNode);
    observer.observe(ghostNode);
    return () => observer.disconnect();
  }, [count]);

  return { row, ghost, fit, natural };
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
  const {
    localize,
    state,
    modeState,
    current,
    labelOf,
    mode,
    modeList,
    when,
    switching,
    settingMode,
    list,
  } = controls;
  const priority = useLetibotPriority({ endpoint, model });
  const drawer = useLetibotDrawer(endpoint, model);
  const modeMenuId = useId();
  const priorityMenuId = useId();
  const moreMenuId = useId();
  const [openMenu, setOpenMenu] = useState<'model' | 'mode' | 'priority' | 'more' | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const { row, ghost, fit, natural } = useChipFit(CHIP_ORDER.length);

  const modelWord = localize('com_ui_model');
  const modeWord = localize('com_ui_mode');
  const modelLabel = labelOf(current);
  const modelDisplay = chipDisplay({
    value: modelLabel,
    state,
    word: modelWord,
    failedSentence: localize('com_ui_letibot_models_failed'),
  });
  const modelChipDisplay: ChipDisplay =
    modelDisplay.kind === 'value'
      ? { kind: 'value', text: shortModelLabel(modelDisplay.text) }
      : modelDisplay;
  const modeDisplay = chipDisplay({
    value: mode ? letibotModeLabel(mode) : '',
    state: modeState,
    word: modeWord,
    failedSentence: localize('com_ui_letibot_modes_failed'),
  });
  const modelAria = chipAria(localize, modelWord, modelDisplay);
  const modeAria = chipAria(localize, modeWord, modeDisplay);
  /* Under `auto` the daemon decides per request from who is looking, so the chip carries the label
     alone rather than claiming `Auto` was set. */
  const priorityWord = priority.set === 'auto' ? null : priorityLabel(localize, priority.set);
  const priorityText = priorityWord ?? localize('com_ui_letibot_priority');
  const priorityAria =
    priorityWord == null
      ? localize('com_ui_letibot_priority')
      : `${localize('com_ui_letibot_priority')}: ${priorityWord}`;

  const finePointer = useFinePointer();
  const modes = modeMenuItems({
    modes: modeList,
    current: mode,
    busy: settingMode,
    onPick: controls.pickMode,
    failed: modeDisplay.kind === 'error' ? { localize, onRetry: controls.retryModes } : undefined,
  });
  const priorities = priorityMenuItems({
    current: priority.set,
    busy: priority.picking,
    localize,
    onPick: priority.pick,
  });
  const chip = drawerChipLabel(localize, drawer.count);

  const icons: Record<ChipKey, ReactNode> = {
    model: <Cpu aria-hidden="true" className="icon-sm me-1.5 shrink-0" />,
    mode: <ShieldCheck aria-hidden="true" className="icon-sm me-1.5 shrink-0" />,
    drawer: null,
    priority: <Gauge aria-hidden="true" className="icon-sm me-1.5 shrink-0" />,
  };
  const shown = new Set<ChipKey>(CHIP_ORDER.slice(0, fit));

  /* What the more menu holds: each chip that did not fit, as the rows its own menu has. */
  const moreItems: MenuItemProps[] = [];
  const section = (rows: MenuItemProps[]) => {
    if (moreItems.length > 0) {
      moreItems.push({ separate: true });
    }
    moreItems.push(...rows);
  };
  if (!shown.has('model')) {
    section(
      sessionMenuItems(controls, () => setSheetOpen(true)).filter(
        (item) => item.id === 'letibot-model-open',
      ),
    );
  }
  if (!shown.has('mode')) {
    section(modes);
  }
  if (!shown.has('drawer')) {
    section([
      {
        id: 'letibot-drawer-open',
        label: chip.value,
        icon: <Users className="text-text-secondary size-4" aria-hidden="true" />,
        onClick: () => requestAnimationFrame(() => drawer.openDrawer('subagents')),
      },
    ]);
  }
  if (!shown.has('priority')) {
    section(priorities);
  }

  const moreLabel = localize('com_ui_letibot_session_more');
  const moreButton = (props: ButtonProps & { testId: string }) => {
    const { testId, ...rest } = props;
    return (
      <Button
        {...rest}
        size="icon"
        variant="header-action"
        aria-label={moreLabel}
        title={moreLabel}
        data-testid={testId}
        className="shrink-0"
      >
        <MoreHorizontal aria-hidden="true" className="icon-sm" />
      </Button>
    );
  };

  return (
    <div
      ref={row}
      data-testid="letibot-chip-row"
      data-fit={fit}
      style={natural > 0 ? ({ '--chip-natural': `${natural}px` } as CSSProperties) : undefined}
      className="relative flex min-w-0 shrink grow-0 basis-(--chip-natural) items-center gap-2 overflow-x-clip"
    >
      {/* The measuring copy: every chip at its natural width, never seen and never focused. */}
      <div
        ref={ghost}
        aria-hidden="true"
        data-testid="letibot-chip-measure"
        className="pointer-events-none invisible absolute start-0 top-0 flex w-max items-center gap-2"
      >
        <ChipButton
          tabIndex={-1}
          testId="letibot-model-chip-measure"
          label=""
          icon={icons.model}
          display={modelChipDisplay}
          open={false}
          busy={false}
        />
        <ChipButton
          tabIndex={-1}
          testId="letibot-mode-chip-measure"
          label=""
          icon={icons.mode}
          display={modeDisplay}
          open={false}
          busy={false}
        />
        <DrawerButton
          tabIndex={-1}
          testId="letibot-drawer-measure"
          label=""
          value={chip.value}
          open={false}
        />
        <ChipButton
          tabIndex={-1}
          testId="letibot-priority-chip-measure"
          label=""
          icon={icons.priority}
          display={{ kind: 'value', text: priorityText }}
          open={false}
          busy={false}
        />
        {moreButton({ tabIndex: -1, testId: 'letibot-chip-more-measure' })}
      </div>
      {shown.has('model') && (
        <ModelPickerPopover
          open={openMenu === 'model'}
          onOpenChange={(open) => setOpenMenu(open ? 'model' : null)}
          trigger={
            <ChipButton
              testId="letibot-model-chip"
              label={modelAria}
              title={modelDisplay.kind === 'value' ? modelAria : undefined}
              icon={icons.model}
              display={modelChipDisplay}
              open={openMenu === 'model'}
              busy={state === 'loading' || switching}
            />
          }
          label={modelWord}
          models={list}
          current={current}
          state={state}
          busy={switching}
          when={when}
          onPick={(id) => {
            setOpenMenu(null);
            controls.pickModel(id);
          }}
          onWhen={controls.setWhen}
          onRetry={controls.retry}
          autoFocusSearch={finePointer}
        />
      )}
      {shown.has('mode') && (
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
                  icon={icons.mode}
                  display={modeDisplay}
                  open={openMenu === 'mode'}
                  busy={settingMode}
                />
              }
            />
          }
        />
      )}
      {/* One entry point for the session drawer: the chip beside the model and mode chips. */}
      {shown.has('drawer') && (
        <DrawerButton
          testId="letibot-drawer-open"
          label={chip.label}
          value={chip.value}
          open={drawer.open}
          onClick={() => (drawer.open ? drawer.close() : drawer.openDrawer('subagents'))}
        />
      )}
      {/* Where the session's calls sit in the queue. A chip of its own: the mode says what the
          session may do, this says how soon it does it. */}
      {shown.has('priority') && (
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
                  icon={icons.priority}
                  display={{ kind: 'value', text: priorityText }}
                  open={openMenu === 'priority'}
                  busy={priority.picking}
                />
              }
            />
          }
        />
      )}
      {/* What did not fit goes here whole, rather than every chip cut to a letter or two. */}
      {moreItems.length > 0 && (
        <DropdownPopup
          portal
          menuId={moreMenuId}
          focusLoop
          unmountOnHide
          minWidth="14rem"
          isOpen={openMenu === 'more'}
          setIsOpen={(open) => setOpenMenu(open ? 'more' : null)}
          items={moreItems}
          trigger={
            <Ariakit.MenuButton
              render={moreButton({
                testId: 'letibot-chip-more',
                'aria-expanded': openMenu === 'more',
              })}
            />
          }
        />
      )}
      {!shown.has('model') && (
        <ModelPickerSheet
          open={sheetOpen}
          onClose={() => setSheetOpen(false)}
          label={modelWord}
          models={list}
          current={current}
          state={state}
          busy={switching}
          when={when}
          onPick={(id) => {
            setSheetOpen(false);
            controls.pickModel(id);
          }}
          onWhen={controls.setWhen}
          onRetry={controls.retry}
          autoFocusSearch={finePointer}
        />
      )}
    </div>
  );
}
