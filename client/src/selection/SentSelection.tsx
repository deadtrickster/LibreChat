import { memo } from 'react';
import { Crosshair } from 'lucide-react';
import { splitSelectionBlocks } from 'librechat-data-provider';
import { useLocalize } from '~/hooks';

/**
 * A sent message's words with the selection blocks that rode with it shown as chips under them.
 * The block stays in the record (it is what the model was sent); here it folds away.
 */
function SentSelection({
  text,
  render,
}: {
  text: string;
  render: (text: string) => React.ReactNode;
}) {
  const localize = useLocalize();
  const { text: words, blocks } = splitSelectionBlocks(text);
  if (blocks.length === 0) {
    return <>{render(text)}</>;
  }
  return (
    <>
      {words ? render(words) : null}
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
