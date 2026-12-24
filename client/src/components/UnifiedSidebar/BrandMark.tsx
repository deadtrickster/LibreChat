import { memo } from 'react';
import { getAppTitle } from '~/utils/documentTitle';
import { BRAND_MARK_URL } from '~/utils/brand';
import { cn } from '~/utils';

/** The product mark. Its name follows APP_TITLE, which startup stores before the sidebar mounts. */
function BrandMark({
  className,
  testId = 'nav-brand-mark',
}: {
  className?: string;
  testId?: string;
}) {
  const title = getAppTitle();
  return (
    <img
      src={BRAND_MARK_URL}
      alt={title}
      title={title}
      draggable={false}
      data-testid={testId}
      className={cn('shrink-0 object-contain select-none', className)}
    />
  );
}

export default memo(BrandMark);
