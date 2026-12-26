import React, { memo } from 'react';
import { CheckCircle2, XCircle, CircleDashed, HelpCircle } from 'lucide-react';
import type { Verdict } from './remarkLibrary';
import { RoleCapability } from 'librechat-data-provider';
import { useLocalize, useRoleCan } from '~/hooks';
import { cn } from '~/utils';

const LOOK: Record<Verdict, { cls: string; Icon: typeof CheckCircle2; key: string }> = {
  SUPPORTED: {
    cls: 'border-status-success-border bg-status-success-subtle text-status-success-strong',
    Icon: CheckCircle2,
    key: 'com_library_verdict_supported',
  },
  CONTRADICTED: {
    cls: 'border-status-error-border bg-status-error-subtle text-status-error-strong',
    Icon: XCircle,
    key: 'com_library_verdict_contradicted',
  },
  PARTIAL: {
    cls: 'border-status-warning-border bg-status-warning-subtle text-status-warning-strong',
    Icon: CircleDashed,
    key: 'com_library_verdict_partial',
  },
  'NOT COVERED': {
    cls: 'border-status-neutral-border bg-status-neutral-subtle text-text-secondary',
    Icon: HelpCircle,
    key: 'com_library_verdict_not_covered',
  },
};

/** The fact-check verdict an answer opens with, as a coloured badge, never colour alone. */
const VerdictBadge = memo(function VerdictBadge({
  verdict,
}: {
  verdict?: string;
  children?: React.ReactNode;
}) {
  const localize = useLocalize();
  const small = useRoleCan(RoleCapability.technicalDetails) ? 'text-xs' : 'text-sm';
  const look = LOOK[(verdict ?? '') as Verdict];
  if (!look) {
    return null;
  }
  const { Icon } = look;
  return (
    <span
      data-testid="library-verdict"
      data-verdict={verdict}
      className={cn(
        'me-1.5 inline-flex items-center gap-1 rounded-md border px-2 py-0.5 align-baseline font-semibold tracking-wide whitespace-nowrap',
        small,
        look.cls,
      )}
    >
      <Icon className="h-3.5 w-3.5" aria-hidden="true" />
      {localize(look.key as 'com_library_verdict_supported')}
    </span>
  );
});

export default VerdictBadge;
