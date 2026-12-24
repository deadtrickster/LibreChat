import { useEffect, useState } from 'react';
import { useSetAtom } from 'jotai';
import { Check, Image as ImageIcon, X } from 'lucide-react';
import { pendingProposalEditsByConvoId } from '@librechat/chat/react';
import { buildOperatorEdit } from 'librechat-data-provider';
import { cn } from '~/utils';
import type { LetibotMediaItem } from 'librechat-data-provider';
import { useLocalize } from '~/hooks';
import { mediaRefusal, MediaBusy, MediaRefusal } from './MediaStatus';
import { useMediaItem } from './useMediaItem';
import type { MediaLoad } from './useMediaItem';
import { useMessageContext } from '~/Providers/MessageContext';
import { isRouted } from '~/selection/store';
import { useImageSelection } from '~/selection/image/useImageSelection';
import type { ImageSelectionView } from '~/selection/image/useImageSelection';

export type MediaReady = { url: string; blob: Blob };

/**
 * A picture as a thumbnail that opens the gallery. Its box is the picture's own shape - the
 * width and height the fence named size the `<img>` before the bytes arrive - so the row never
 * moves when the picture lands; a picture the fence gave no shape for keeps a square.
 */
type MediaImageProps = {
  item: LetibotMediaItem;
  endpoint: string;
  model: string;
  active: boolean;
  /** Tells the row the picture's bytes are ready, for the gallery the thumbnails share. */
  register?: (id: string, value: MediaReady | null) => void;
  onOpen?: () => void;
};

/** A picture a session made can be selected, once its bytes are here, in a chat of one's own. */
export function MediaImage(props: MediaImageProps) {
  const { conversationId } = useMessageContext();
  const load = useMediaItem(props.endpoint, props.model, props.item, props.active);
  return isRouted(conversationId) ? (
    <SelectableMediaImage {...props} load={load} />
  ) : (
    <MediaImageView {...props} load={load} selectable={null} />
  );
}

function SelectableMediaImage(props: MediaImageProps & { load: MediaLoad }) {
  const { load } = props;
  const selectable = useImageSelection({
    src: load.status === 'ready' ? load.url : '',
    alt: props.item.name,
    fileId: `media-${props.item.id}`,
  });
  return <MediaImageView {...props} selectable={selectable} />;
}

function MediaImageView({
  item,
  register,
  onOpen,
  load,
  selectable,
}: MediaImageProps & { load: MediaLoad; selectable: ImageSelectionView | null }) {
  const localize = useLocalize();
  const readyUrl = load.status === 'ready' ? load.url : undefined;
  const readyBlob = load.status === 'ready' ? load.blob : undefined;
  const [broken, setBroken] = useState(false);

  useEffect(() => {
    setBroken(false);
  }, [readyUrl]);

  useEffect(() => {
    if (!readyUrl || !readyBlob || !register) {
      return;
    }
    register(item.id, { url: readyUrl, blob: readyBlob });
    return () => register(item.id, null);
  }, [readyUrl, readyBlob, item.id, register]);

  const refusal = mediaRefusal(load, broken, item);
  if (refusal) {
    return <MediaRefusal item={item} code={refusal.code} message={refusal.message} />;
  }

  const sized = item.width != null && item.height != null && item.width > 0 && item.height > 0;
  const shownUrl = (readyUrl && selectable?.displaySrc) || readyUrl;
  const button = (
    <button
      type="button"
      data-testid="letibot-media-image"
      data-media-id={item.id}
      data-status={load.status}
      aria-label={localize('com_ui_letibot_media_open_image', { 0: item.name })}
      aria-haspopup="dialog"
      aria-disabled={!readyUrl}
      title={item.name}
      onClick={
        readyUrl
          ? (event) => {
              if (!selectable?.onImageClick(event)) {
                onOpen?.();
              }
            }
          : undefined
      }
      className={cn(
        'border-border-light bg-surface-secondary relative h-40 max-w-full overflow-hidden rounded-lg border',
        sized ? 'min-w-10' : 'w-40',
        !readyUrl && 'cursor-default',
        'focus-visible:ring-text-primary focus-visible:ring-offset-surface-primary focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:outline-hidden',
      )}
    >
      {sized ? (
        <img
          src={shownUrl}
          alt={item.name}
          width={item.width ?? undefined}
          height={item.height ?? undefined}
          onError={() => setBroken(true)}
          className="block h-full w-auto max-w-full object-contain"
        />
      ) : (
        readyUrl && (
          <img
            src={shownUrl}
            alt={item.name}
            onError={() => setBroken(true)}
            className="block h-full w-full object-contain"
          />
        )
      )}
      {selectable?.outlines}
      {!readyUrl && (
        <span
          className="text-text-secondary pointer-events-none absolute inset-0 flex items-center justify-center"
          aria-hidden="true"
        >
          <ImageIcon className="size-6" />
        </span>
      )}
      {!readyUrl && load.status === 'loading' && (
        <MediaBusy className="bg-surface-secondary/80 absolute inset-0" />
      )}
    </button>
  );
  if (!selectable) {
    return button;
  }
  return (
    <div
      className="group relative flex max-w-full flex-col"
      data-testid="letibot-media-image-frame"
    >
      <div className="relative">
        {button}
        {selectable.selectButton}
      </div>
      {selectable.strip}
      {item.proposal?.state === 'proposed' && <SessionProposal item={item} />}
      {selectable.editor}
    </div>
  );
}

/**
 * A picture the session offers as an edit: Accept asks it to go on with this version, Reject
 * keeps the old one and rides with the next message. The session applies the answer itself.
 */
function SessionProposal({ item }: { item: LetibotMediaItem }) {
  const localize = useLocalize();
  const { conversationId } = useMessageContext();
  const setPending = useSetAtom(pendingProposalEditsByConvoId(conversationId ?? ''));
  const [answered, setAnswered] = useState<'accepted' | 'rejected' | null>(null);
  const proposal = item.proposal!;
  const base = proposal.base_version ?? 1;
  const send = (accept: boolean) => {
    const text = buildOperatorEdit({
      kind: 'proposal',
      id: proposal.id,
      proposalKind: 'image',
      action: accept ? 'accepted' : 'rejected',
      from: base,
      to: accept ? base + 1 : base,
      text: '',
    });
    setPending((prev) => [
      ...prev,
      { key: `media:${item.id}:${proposal.id}`, label: text, text, send: accept },
    ]);
    setAnswered(accept ? 'accepted' : 'rejected');
  };
  const button =
    'text-text-primary hover:bg-surface-hover inline-flex min-h-10 items-center gap-1 rounded-md px-2 text-xs focus-visible:ring-2 focus-visible:ring-ring-primary focus-visible:outline-none sm:min-h-8';
  return (
    <div
      className="border-border-light bg-surface-secondary mt-1 flex max-w-lg flex-wrap items-center gap-1 rounded-lg border p-1 text-xs"
      data-testid="letibot-media-proposal"
      role="group"
      aria-label={localize('com_ui_image_proposal')}
    >
      <span className="ps-1 font-medium">{localize('com_ui_image_proposal')}</span>
      {answered ? (
        <span className="text-text-secondary" data-testid="letibot-media-proposal-answered">
          {localize(
            answered === 'accepted'
              ? 'com_ui_image_proposal_accepted'
              : 'com_ui_image_proposal_rejected',
          )}
        </span>
      ) : (
        <span className="ms-auto flex gap-1">
          <button type="button" className={button} onClick={() => send(true)}>
            <Check className="h-3.5 w-3.5" aria-hidden="true" />
            {localize('com_ui_image_proposal_accept')}
          </button>
          <button type="button" className={button} onClick={() => send(false)}>
            <X className="h-3.5 w-3.5" aria-hidden="true" />
            {localize('com_ui_image_proposal_reject')}
          </button>
        </span>
      )}
    </div>
  );
}
