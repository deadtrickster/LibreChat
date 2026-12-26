import React from 'react';
import { WrapText } from 'lucide';
import { useLocalize } from '@librechat/client';
import ActionButton from './ActionButton';

interface WrapButtonProps {
  isWrapped: boolean;
  onClick: () => void;
  tabIndex?: number;
  className?: string;
}

/** Toggles line wrapping in one code block; the label stays put and `aria-pressed` carries state. */
export default function WrapButton({
  isWrapped,
  onClick,
  tabIndex,
  className,
}: WrapButtonProps): React.JSX.Element {
  const localize = useLocalize();
  const label = localize('com_ui_wrap_lines');

  return (
    <ActionButton
      icon={WrapText}
      isActive={false}
      pressed={isWrapped}
      label={label}
      activeLabel={label}
      iconOnly
      onClick={onClick}
      tabIndex={tabIndex}
      className={className}
    />
  );
}
