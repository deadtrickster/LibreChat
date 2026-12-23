import React, { useId, useState } from 'react';
import type { ReactNode } from 'react';
import * as Ariakit from '@ariakit/react';
import { useQueryClient } from '@tanstack/react-query';
import { useAtomValue, useSetAtom } from 'jotai';
import {
  Button,
  DropdownPopup,
  TooltipAnchor,
  cn,
  disclosureChevronVariants,
  useToastContext,
} from '@librechat/client';
import type { ButtonProps } from '@librechat/client';
import { Check, ChevronDown, Ellipsis } from 'lucide-react';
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
import { letibotCardRequestAtom, letibotModeAtom, letibotModeKey } from './state';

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

/** The modes a session can be set to. A mode that needs consent is confirmed on its own card. */
export function modeMenuItems(options: {
  current?: string;
  busy: boolean;
  onPick: (mode: string) => void;
}): MenuItemProps[] {
  const { current, busy, onPick } = options;
  return LETIBOT_MODES.map((mode) => ({
    id: `letibot-mode-${mode.id}`,
    label: mode.label,
    icon: current === mode.id ? <Check className="text-text-primary size-4" /> : undefined,
    ariaChecked: current === mode.id,
    ariaRole: 'menuitemradio',
    disabled: busy,
    onClick: () => onPick(mode.id),
  }));
}

/** The label for one of the three words `/priority` takes. */
const PRIORITY_LABEL_KEY: Record<LetibotPrioritySet, string> = {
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
}: {
  endpoint: string;
  model: string;
  conversationId?: string | null;
  isSubmitting: boolean;
}) {
  const localize = useLocalize();
  const { showToast } = useToastContext();
  const models = useLetibotModelsQuery(endpoint, model);
  const switchModel = useSwitchLetibotModelMutation(endpoint, model);
  const setMode = useSetLetibotModeMutation(endpoint, model);
  const modeChoices = useAtomValue(letibotModeAtom);
  const setModeChoices = useSetAtom(letibotModeAtom);
  const askForCard = useSetAtom(letibotCardRequestAtom);

  /** Until the user touches it, a switch waits for the turn end only while a turn is running. */
  const [askedWhen, setAskedWhen] = useState<LetibotModelWhen | null>(null);
  const when: LetibotModelWhen = askedWhen ?? (isSubmitting ? 'turn_end' : 'now');

  const current = models.data?.current ?? '';
  const list = models.data?.models ?? [];
  /** head-api names a model by its id; the chip and the toast read the label it came with. */
  const labelOf = (id: string) => list.find((entry) => entry.id === id)?.label ?? id;
  const mode = modeChoices[letibotModeKey(endpoint, model)];
  let state: MenuState = 'ready';
  if (models.isLoading) {
    state = 'loading';
  } else if (models.isError) {
    state = 'error';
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
        onError: () =>
          showToast({
            message: localize('com_ui_letibot_model_switch_failed'),
            status: 'error',
          }),
      },
    );
  };

  const pickMode = (next: string) => {
    setMode.mutate(
      { endpoint, model, mode: next },
      {
        onSuccess: (outcome) => {
          if (!outcome.set) {
            /* The consent card is the act that sets the mode: show it, and move the pointer there. */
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
            [letibotModeKey(endpoint, model)]: outcome.mode,
          }));
          showToast({
            message: localize('com_ui_letibot_mode_set', { mode: letibotModeLabel(outcome.mode) }),
            status: 'success',
          });
        },
        onError: () =>
          showToast({ message: localize('com_ui_letibot_mode_failed'), status: 'error' }),
      },
    );
  };

  return {
    localize,
    state,
    current,
    labelOf,
    mode,
    when,
    switching: switchModel.isLoading,
    settingMode: setMode.isLoading,
    list,
    pickModel,
    pickMode,
    setWhen: setAskedWhen,
    retry: () => void models.refetch(),
  };
}

/** The chip's box: the header's outline control, a truncated value and a chevron. It forwards its
 *  ref so `Ariakit.MenuButton` can anchor the menu to it. */
const ChipButton = React.forwardRef<
  HTMLButtonElement,
  {
    label: string;
    value: string;
    open: boolean;
    busy: boolean;
    testId: string;
  } & ButtonProps
>(({ label, value, open, busy, testId, className, ...props }, ref) => (
  <Button
    ref={ref}
    {...props}
    size="sm"
    variant="header-action"
    aria-label={label}
    aria-expanded={open}
    aria-busy={busy || undefined}
    data-testid={testId}
    className={cn('max-w-44 min-w-0', className)}
  >
    <span className="truncate">{value}</span>
    <ChevronDown className={cn(disclosureChevronVariants({ expanded: open }), 'icon-sm ms-1.5')} />
  </Button>
));

ChipButton.displayName = 'ChipButton';

/**
 * What a letibot chat runs: the LLM behind the session, and the mode it is allowed to work in. In
 * LibreChat the conversation's model is the session itself, so these two say what the model picker
 * beside them cannot. On a phone they collapse into one session menu.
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
  if (endpoint !== LETIBOT_ENDPOINT || model == null || model === '') {
    return null;
  }
  return (
    <SessionChips
      endpoint={endpoint}
      model={model}
      conversationId={conversationId}
      isSubmitting={isSubmitting}
      isSmallScreen={isSmallScreen}
    />
  );
}

function SessionChips({
  endpoint,
  model,
  conversationId,
  isSubmitting,
  isSmallScreen,
}: {
  endpoint: string;
  model: string;
  conversationId?: string | null;
  isSubmitting: boolean;
  isSmallScreen: boolean;
}) {
  const controls = useSessionControls({ endpoint, model, conversationId, isSubmitting });
  const priority = useLetibotPriority({ endpoint, model });
  const { localize, state, current, labelOf, mode, when, switching, settingMode, list } = controls;
  const modelMenuId = useId();
  const modeMenuId = useId();
  const priorityMenuId = useId();
  const sessionMenuId = useId();
  const [openMenu, setOpenMenu] = useState<'model' | 'mode' | 'priority' | 'session' | null>(null);

  let modelLabel = current === '' ? localize('com_ui_model') : labelOf(current);
  if (state === 'loading') {
    modelLabel = localize('com_ui_loading');
  }
  /* With no mode set yet the word is the label, not a claim about what the session runs in. */
  const modeLabel = mode == null ? localize('com_ui_mode') : letibotModeLabel(mode);
  const modeAria =
    mode == null ? localize('com_ui_mode') : `${localize('com_ui_mode')}: ${modeLabel}`;
  /* Under `auto` the session has no word of its own: the daemon decides per request from who is
     looking, so the chip carries the label alone rather than claiming `Auto` was set. */
  const priorityWord = priority.set === 'auto' ? null : priorityLabel(localize, priority.set);
  const priorityText = priorityWord ?? localize('com_ui_letibot_priority');
  const priorityAria =
    priorityWord == null
      ? localize('com_ui_letibot_priority')
      : `${localize('com_ui_letibot_priority')}: ${priorityWord}`;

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
  const modes = modeMenuItems({ current: mode, busy: settingMode, onPick: controls.pickMode });
  const priorities = priorityMenuItems({
    current: priority.set,
    busy: priority.picking,
    localize,
    onPick: priority.pick,
  });

  if (isSmallScreen) {
    const sessionLabel = localize('com_ui_letibot_session_controls');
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
                label={`${localize('com_ui_letibot_llm')}: ${modelLabel}`}
                value={modelLabel}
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
                value={modeLabel}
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
                value={priorityText}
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
