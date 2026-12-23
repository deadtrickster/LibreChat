import { memo } from 'react';
import { getAppTitle } from '~/utils/documentTitle';
import { cn } from '~/utils';

/** The product mark. Its name follows APP_TITLE, which startup stores before the sidebar mounts. */
function BrandMark({ className }: { className?: string }) {
  const title = getAppTitle();
  return (
    <img
      src="assets/logo.svg"
      alt={title}
      title={title}
      draggable={false}
      data-testid="nav-brand-mark"
      className={cn('shrink-0 object-contain select-none', className)}
    />
  );
}

export default memo(BrandMark);
