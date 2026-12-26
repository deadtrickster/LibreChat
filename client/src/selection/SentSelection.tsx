import { memo } from 'react';
import { Crosshair } from 'lucide-react';
import { splitSelectionBlocks, splitSelectionHint } from 'librechat-data-provider';
import { useLocalize } from '~/hooks';

/**
 * A sent message's words with the selection blocks that rode with it shown as chips under them,
 * and the hint line (a selection offered, not attached) as a quiet note. Both stay in the record
 * (they are what the model was sent); here they fold away.
 */
function SentSelection({
  text,
  render,
}: {
  text: string;
  render: (text: string) => React.ReactNode;
}) {
  const localize = useLocalize();
  const { text: unhinted, hint } = splitSelectionHint(text);
  const { text: words, blocks } = splitSelectionBlocks(unhinted);
  if (blocks.length === 0 && hint == null) {
    return <>{render(text)}</>;
  }
  return (
    <>
      {words ? render(words) : null}
      {hint != null && (
        <div
          className="not-prose text-text-secondary mt-1 inline-flex max-w-full items-center gap-1.5 text-xs"
          title={localize('com_ui_selection_hinted_title')}
          data-testid="sent-selection-hint"
        >
          <Crosshair className="size-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 truncate">
            {localize('com_ui_selection_hinted', { 0: hint })}
          </span>
        </div>
      )}
      {blocks.map((block, i) => (
        <details
          key={i}
          className="not-prose mt-2 max-w-full text-xs whitespace-normal"
          data-testid="sent-selection"
        >
          <summary className="border-border-medium bg-surface-secondary text-text-secondary inline-flex min-h-10 max-w-full cursor-pointer list-none items-center gap-1.5 rounded-full border px-3">
            <Crosshair className="size-3.5 shrink-0" aria-hidden="true" />
            <span className="min-w-0 truncate">
              {localize('com_ui_selection_sent', { 0: block.headings.join('; ') })}
            </span>
          </summary>
          <pre className="bg-surface-primary-alt text-text-secondary mt-1 overflow-x-auto rounded-md p-2 font-mono text-xs whitespace-pre-wrap">
            {block.body}
          </pre>
        </details>
      ))}
    </>
  );
}

export default memo(SentSelection);
