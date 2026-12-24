import { useCallback, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ChevronDown, ExternalLink } from 'lucide-react';
import { Button, Spinner } from '@librechat/client';
import type { GalleryArtifact } from '~/data-provider/ArtifactsGallery';
import { useArtifactsGalleryQuery } from '~/data-provider/ArtifactsGallery';
import useDrawerViewport from '~/hooks/Nav/useDrawerViewport';
import useSidebarToggle from '~/hooks/Nav/useSidebarToggle';
import { chatArtifactKey, previewDocument, rendersInFrame } from './utils';
import { useLocalize } from '~/hooks';
import { cn } from '~/utils';

const SOURCE_PREVIEW_CHARS = 4000;
const OPEN_WAIT_MS = 8000;

/** Clicks the chat's own trigger once the chat has rendered it, so the pane opens as it would there. */
const openWhenRendered = (key: string) => {
  const started = Date.now();
  const tick = () => {
    const trigger = document.querySelector<HTMLElement>(`[data-artifact-trigger="${key}"]`);
    if (trigger) {
      trigger.scrollIntoView({ block: 'center' });
      if (trigger.getAttribute('aria-expanded') !== 'true') {
        trigger.click();
      }
      return;
    }
    if (Date.now() - started < OPEN_WAIT_MS) {
      window.setTimeout(tick, 150);
    }
  };
  tick();
};

function Preview({ item }: { item: GalleryArtifact }) {
  const localize = useLocalize();
  if (rendersInFrame(item.type)) {
    return (
      <iframe
        title={item.title || localize('com_ui_artifacts')}
        sandbox="allow-scripts"
        srcDoc={previewDocument(item.content)}
        className="border-border-light h-60 w-full rounded-md border bg-white"
        data-testid="artifacts-gallery-frame"
      />
    );
  }
  return (
    <pre
      className="bg-surface-secondary text-text-secondary max-h-60 overflow-auto rounded-md p-2 text-xs whitespace-pre-wrap"
      data-testid="artifacts-gallery-source"
    >
      {item.content.slice(0, SOURCE_PREVIEW_CHARS)}
    </pre>
  );
}

function Row({
  item,
  expanded,
  onToggle,
  onOpen,
}: {
  item: GalleryArtifact;
  expanded: boolean;
  onToggle: () => void;
  onOpen: () => void;
}) {
  const localize = useLocalize();
  const format =
    item.type
      .split('/')
      .pop()
      ?.replace(/^vnd\./, '') ?? '';
  const previewId = `artifacts-gallery-preview-${item.id}`;
  return (
    <li
      className="border-border-light border-b last:border-b-0"
      data-testid="artifacts-gallery-item"
    >
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls={previewId}
        onClick={onToggle}
        className="hover:bg-surface-hover focus-visible:ring-text-primary flex w-full items-center gap-2 rounded-md px-2 py-2 text-start focus-visible:ring-2 focus-visible:outline-hidden"
      >
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="text-text-primary truncate text-sm font-medium">
            {item.title || localize('com_ui_untitled')}
          </span>
          <span className="text-text-secondary truncate text-xs">
            {item.conversationTitle || localize('com_ui_untitled')}
            {' · '}
            {new Date(item.createdAt).toLocaleDateString()}
          </span>
        </span>
        {format !== '' && (
          <span className="text-text-tertiary ring-border-light text-3xs shrink-0 rounded px-1.5 leading-5 font-medium tracking-wide uppercase ring-1 ring-inset">
            {format}
          </span>
        )}
        <ChevronDown
          className={cn(
            'text-text-secondary size-4 shrink-0 transition-transform',
            expanded && 'rotate-180',
          )}
          aria-hidden="true"
        />
      </button>
      {expanded && (
        <div id={previewId} className="flex flex-col gap-2 px-2 pb-3">
          <Preview item={item} />
          <Button
            variant="outline"
            size="sm"
            className="self-start"
            onClick={onOpen}
            data-testid="artifacts-gallery-open"
          >
            <ExternalLink className="size-4" aria-hidden="true" />
            {localize('com_ui_artifacts_gallery_open')}
          </Button>
        </div>
      )}
    </li>
  );
}

/** Every artifact across the user's chats, newest first, each opening a preview and its chat. */
export default function ArtifactsGalleryPanel() {
  const localize = useLocalize();
  const navigate = useNavigate();
  const isDrawer = useDrawerViewport();
  const { setSidebarOpen } = useSidebarToggle();
  const query = useArtifactsGalleryQuery();
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const items = query.data?.pages.flatMap((page) => page.items) ?? [];

  const open = useCallback(
    (item: GalleryArtifact) => {
      const go = () => {
        navigate(`/c/${item.conversationId}`);
        openWhenRendered(chatArtifactKey(item));
      };
      if (isDrawer) {
        setSidebarOpen(false, go);
      } else {
        go();
      }
    },
    [isDrawer, navigate, setSidebarOpen],
  );

  let body: React.ReactNode;
  if (query.isLoading) {
    body = (
      <div className="flex justify-center py-6">
        <Spinner className="size-5" />
      </div>
    );
  } else if (query.isError) {
    body = (
      <p className="text-text-secondary px-2 py-4 text-sm" role="alert">
        {localize('com_ui_artifacts_gallery_error')}
      </p>
    );
  } else if (items.length === 0) {
    body = (
      <p className="text-text-secondary px-2 py-4 text-sm">
        {localize('com_ui_artifacts_gallery_empty')}
      </p>
    );
  } else {
    body = (
      <ul className="flex flex-col" aria-label={localize('com_ui_artifacts')}>
        {items.map((item) => (
          <Row
            key={item.id}
            item={item}
            expanded={expandedId === item.id}
            onToggle={() => setExpandedId((current) => (current === item.id ? null : item.id))}
            onOpen={() => open(item)}
          />
        ))}
      </ul>
    );
  }

  return (
    <section
      className="touch-floor flex h-full w-full flex-col overflow-hidden"
      aria-labelledby="artifacts-gallery-heading"
      data-testid="artifacts-gallery"
    >
      <div className="shrink-0 px-3 pt-3 pb-2">
        <h2 id="artifacts-gallery-heading" className="text-text-primary text-sm font-semibold">
          {localize('com_ui_artifacts')}
        </h2>
        <p className="text-text-secondary text-xs">{localize('com_ui_artifacts_gallery_hint')}</p>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-1 pb-3">
        {body}
        {query.hasNextPage === true && (
          <div className="flex justify-center pt-2">
            <Button
              variant="outline"
              size="sm"
              disabled={query.isFetchingNextPage}
              onClick={() => void query.fetchNextPage()}
            >
              {localize('com_ui_load_more')}
            </Button>
          </div>
        )}
      </div>
    </section>
  );
}
