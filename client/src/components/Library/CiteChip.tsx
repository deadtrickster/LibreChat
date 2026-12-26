import React, { memo } from 'react';
import { BookOpen } from 'lucide-react';
import { libraryViewer } from './store';
import { RoleCapability } from 'librechat-data-provider';
import { useLocalize, useRoleCan } from '~/hooks';

/** A library citation in an answer: one tap opens the cited page beside the chat. */
const CiteChip = memo(function CiteChip({ cite }: { cite?: string; children?: React.ReactNode }) {
  const localize = useLocalize();
  const small = useRoleCan(RoleCapability.technicalDetails) ? 'text-xs' : 'text-sm';
  if (!cite) {
    return null;
  }
  const page = cite.split('.')[1];
  const label =
    page && page !== '-'
      ? localize('com_library_cite_page', { 0: page })
      : localize('com_library_cite_source');
  return (
    <button
      type="button"
      data-testid="library-cite"
      data-cite={cite}
      title={localize('com_library_open_cited')}
      aria-label={`${localize('com_library_open_cited')}: ${label}`}
      onClick={() => libraryViewer.open(cite)}
      className="group mx-0.5 inline-flex items-center justify-center align-baseline max-md:-my-2.5 max-md:min-h-10 max-md:min-w-10"
    >
      {/* On a phone the button is a 40px target around a pill that keeps the line's height. */}
      <span
        className={`border-border-medium bg-surface-secondary text-text-primary group-hover:bg-surface-hover inline-flex items-center gap-1 rounded-full border px-2 py-0 ${small} leading-5 font-medium whitespace-nowrap`}
      >
        <BookOpen className="h-3 w-3 shrink-0" aria-hidden="true" />
        {label}
      </span>
    </button>
  );
});

export default CiteChip;
