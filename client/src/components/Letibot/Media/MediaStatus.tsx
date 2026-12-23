import { Loader2, TriangleAlert } from 'lucide-react';
import { cn } from '~/utils';
import type { LetibotMediaItem } from 'librechat-data-provider';
import { useLocalize } from '~/hooks';
import type { TranslationKeys } from '~/hooks';
import type { MediaLoad } from './useMediaItem';

/** Why an item is not shown, by the code head-api refused it with. */
function refusalKey(code: string): TranslationKeys {
  switch (code) {
    case 'outside_workspace':
      return 'com_ui_letibot_media_outside_workspace';
    case 'no_media':
      return 'com_ui_letibot_media_no_media';
    case 'too_large':
      return 'com_ui_letibot_media_too_large';
    case 'head_unreachable':
      return 'com_ui_letibot_media_unreachable';
    case 'undecodable':
      return 'com_ui_letibot_media_undecodable';
    case 'unauthorized':
    case 'not_owner':
    case 'no_user_key':
      return 'com_ui_letibot_media_not_yours';
    default:
      return 'com_ui_letibot_media_failed';
  }
}

/** One quiet line in the item's place: never a broken image, and not the head's whole sentence. */
export function MediaRefusal({
  item,
  code,
  message,
}: {
  item: LetibotMediaItem;
  code: string;
  message: string;
}) {
  const localize = useLocalize();
  return (
    <div
      role="status"
      data-testid="letibot-media-error"
      data-code={code}
      className="text-text-secondary flex w-full min-w-0 items-center gap-1.5 text-xs"
    >
      <TriangleAlert className="size-3.5 shrink-0" aria-hidden="true" />
      <span className="min-w-0 truncate" title={message}>
        {item.name} · {localize('com_ui_letibot_media_not_shown')}: {localize(refusalKey(code))}
      </span>
    </div>
  );
}

/** Why an item is not shown, once its load failed or its bytes did not decode; null while it is
 *  still on its way or whole. */
export function mediaRefusal(
  load: MediaLoad,
  undecodable: boolean,
  item: LetibotMediaItem,
): { code: string; message: string } | null {
  if (load.status === 'error') {
    return { code: load.code, message: load.message };
  }
  return undecodable ? { code: 'undecodable', message: `${item.mime} ${item.name}` } : null;
}

/** A spinner where an item's bytes are on their way; silent helper text names what is happening. */
export function MediaBusy({ className }: { className?: string }) {
  const localize = useLocalize();
  return (
    <span
      role="status"
      aria-label={localize('com_ui_loading')}
      className={cn('flex items-center justify-center', className)}
    >
      <Loader2 className="text-text-secondary size-5 animate-spin" aria-hidden="true" />
    </span>
  );
}
