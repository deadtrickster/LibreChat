import { useId, useState } from 'react';
import * as Ariakit from '@ariakit/react';
import { Check, ListCollapse } from 'lucide-react';
import { TOOL_VERBOSITIES } from '@librechat/chat';
import { DropdownPopup, TooltipAnchor, Button } from '@librechat/client';
import type { ToolVerbosity } from '@librechat/chat';
import type { TranslationKeys } from '~/hooks';
import type * as t from '~/common';
import { useToolVerbosityControl } from '~/store/toolVerbosity';
import { useLocalize } from '~/hooks';
import { cn } from '~/utils';

/* The control holds only the level: the group that reads it lives in the lazily loaded message
   parts, and this header button must not pull that chunk into the boot path. */

export const VERBOSITY_LABEL: Record<ToolVerbosity, TranslationKeys> = {
  native: 'com_ui_tool_detail_native',
  detailed: 'com_ui_tool_detail_detailed',
  raw: 'com_ui_tool_detail_raw',
};

/** One radio item per level, for the header's own menu and the phone's overflow menu alike. */
export function useToolVerbosityMenu(conversationId?: string | null) {
  const localize = useLocalize();
  const { level, setLevel } = useToolVerbosityControl(conversationId);
  const items: t.MenuItemProps[] = TOOL_VERBOSITIES.map((option) => ({
    id: `tool-detail-${option}`,
    label: localize(VERBOSITY_LABEL[option]),
    ariaChecked: option === level,
    ariaRole: 'menuitemradio',
    icon: (
      <Check
        className={cn('size-4', option === level ? 'text-text-primary' : 'invisible')}
        aria-hidden="true"
      />
    ),
    onClick: () => setLevel(option),
  }));
  const title = `${localize('com_ui_tool_detail')}: ${localize(VERBOSITY_LABEL[level])}`;
  return { level, items, title };
}

/** The header's tool-detail button on a wide screen; a phone reaches the same items through the
 *  overflow menu. */
export default function ToolVerbosityButton({
  conversationId,
  className,
}: {
  conversationId?: string | null;
  className?: string;
}) {
  const menuId = useId();
  const [isOpen, setIsOpen] = useState(false);
  const { level, items, title } = useToolVerbosityMenu(conversationId);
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
              data-testid="tool-detail-button"
              data-level={level}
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
