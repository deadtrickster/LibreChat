import { useId, useState } from 'react';
import * as Ariakit from '@ariakit/react';
import { Check, ListCollapse } from 'lucide-react';
import {
  VERBOSITY_PROFILES,
  profileOf,
  profileSet,
  shownLevel,
  undrawable,
  withSwitch,
} from '@librechat/chat';
import { DropdownPopup, TooltipAnchor, Button } from '@librechat/client';
import type {
  VerbosityLevel,
  VerbosityProfileName,
  VerbositySwitch,
  Visibility,
} from '@librechat/chat';
import type { TranslationKeys } from '~/hooks';
import type * as t from '~/common';
import { useVerbosityControl } from '~/store/verbosity';
import { useLocalize } from '~/hooks';
import { cn } from '~/utils';

/* The control holds only the set: what reads it lives in the lazily loaded message parts, and
   this header button must not pull that chunk into the boot path. */

export const PROFILE_NAME: Record<VerbosityProfileName, TranslationKeys> = {
  conversation: 'com_ui_verbosity_conversation',
  'read-edits': 'com_ui_verbosity_read_edits',
  terse: 'com_ui_verbosity_terse',
  normal: 'com_ui_verbosity_normal',
  loud: 'com_ui_verbosity_loud',
};

export const PROFILE_WHY: Record<VerbosityProfileName, TranslationKeys> = {
  conversation: 'com_ui_verbosity_conversation_why',
  'read-edits': 'com_ui_verbosity_read_edits_why',
  terse: 'com_ui_verbosity_terse_why',
  normal: 'com_ui_verbosity_normal_why',
  loud: 'com_ui_verbosity_loud_why',
};

/** The per-kind switches, as the TUI's `/verbosity SWITCH=LEVEL` sets them. `tools` has two
 *  rows: shown, and its payloads open. */
const TOGGLES: ReadonlyArray<{
  id: string;
  label: TranslationKeys;
  switch: VerbositySwitch;
  on: (vis: Visibility) => boolean;
  level: (on: boolean) => VerbosityLevel;
}> = [
  {
    id: 'edits',
    label: 'com_ui_verbosity_show_edits',
    switch: 'edits',
    on: (vis) => vis.edits !== 'hidden',
    level: (on) => (on ? shownLevel('edits') : 'hidden'),
  },
  {
    id: 'tools',
    label: 'com_ui_verbosity_show_tools',
    switch: 'tools',
    on: (vis) => vis.tools !== 'hidden',
    level: (on) => (on ? shownLevel('tools') : 'hidden'),
  },
  {
    id: 'tool-payloads',
    label: 'com_ui_verbosity_open_tools',
    switch: 'tools',
    on: (vis) => vis.tools === 'open',
    level: (on) => (on ? 'open' : shownLevel('tools')),
  },
  {
    id: 'thinking',
    label: 'com_ui_verbosity_show_thinking',
    switch: 'thinking',
    on: (vis) => vis.thinking !== 'hidden',
    level: (on) => (on ? shownLevel('thinking') : 'hidden'),
  },
  {
    id: 'system',
    label: 'com_ui_verbosity_show_system',
    switch: 'system',
    on: (vis) => vis.system !== 'hidden',
    level: (on) => (on ? shownLevel('system') : 'hidden'),
  },
];

/** The verbosity's own name: the profile's, else `custom`. */
export function useVerbosityName(vis: Visibility): string {
  const localize = useLocalize();
  const profile = profileOf(vis);
  return profile != null ? localize(PROFILE_NAME[profile]) : localize('com_ui_verbosity_custom');
}

/**
 * The TUI's card as menu items: its five profiles as one radio group, then the switches each
 * profile is made of. A switch the ladder cannot draw from here is offered disabled, as the TUI
 * refuses it. The header's own menu and the phone's overflow menu use the same items.
 */
export function useVerbosityMenu(conversationId?: string | null) {
  const localize = useLocalize();
  const { visibility, setVisibility } = useVerbosityControl(conversationId);
  const current = profileOf(visibility);
  const value = useVerbosityName(visibility);
  const profiles: t.MenuItemProps[] = VERBOSITY_PROFILES.map(({ name }) => ({
    id: `verbosity-${name}`,
    label: `${localize(PROFILE_NAME[name])} - ${localize(PROFILE_WHY[name])}`,
    ariaChecked: name === current,
    ariaRole: 'menuitemradio',
    icon: (
      <Check
        className={cn('size-4', name === current ? 'text-text-primary' : 'invisible')}
        aria-hidden="true"
      />
    ),
    onClick: () => setVisibility(profileSet(name)),
  }));
  const toggles: t.MenuItemProps[] = TOGGLES.map((toggle) => {
    const on = toggle.on(visibility);
    const next = withSwitch(visibility, toggle.switch, toggle.level(!on));
    return {
      id: `verbosity-switch-${toggle.id}`,
      label: localize(toggle.label),
      ariaChecked: on,
      ariaRole: 'menuitemcheckbox',
      hideOnClick: false,
      disabled: undrawable(next) != null,
      icon: (
        <Check
          className={cn('size-4', on ? 'text-text-primary' : 'invisible')}
          aria-hidden="true"
        />
      ),
      onClick: () => setVisibility(next),
    };
  });
  const items: t.MenuItemProps[] = [...profiles, { separate: true }, ...toggles];
  const title = `${localize('com_ui_verbosity')}: ${value}`;
  return { visibility, value, items, title };
}

/** The header's verbosity button on a wide screen; a phone reaches the same items through the
 *  overflow menu. */
export default function VerbosityButton({
  conversationId,
  className,
}: {
  conversationId?: string | null;
  className?: string;
}) {
  const menuId = useId();
  const [isOpen, setIsOpen] = useState(false);
  const { visibility, items, title } = useVerbosityMenu(conversationId);
  return (
    <DropdownPopup
      portal={true}
      menuId={menuId}
      focusLoop={true}
      unmountOnHide={true}
      isOpen={isOpen}
      setIsOpen={setIsOpen}
      items={items}
      trigger={
        <TooltipAnchor
          description={title}
          render={
            <Ariakit.MenuButton
              data-testid="verbosity-button"
              data-level={profileOf(visibility) ?? 'custom'}
              aria-label={title}
              aria-expanded={isOpen}
              render={
                <Button
                  size="icon"
                  variant="header-action"
                  className={cn('size-9 shrink-0', className)}
                />
              }
            >
              <ListCollapse className="icon-md" aria-hidden="true" />
            </Ariakit.MenuButton>
          }
        />
      }
    />
  );
}
