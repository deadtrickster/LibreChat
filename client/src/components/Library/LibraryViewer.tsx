import React, { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { ExternalLink, X } from 'lucide-react';
import { Spinner } from '@librechat/client';
import { useLibraryPageImage, useLibraryPageQuery } from './api';
import type { LibraryPage } from './api';
import { libraryViewer, useLibraryViewer } from './store';
import { markedText } from './marks';
import { useLocalize } from '~/hooks';

/**
 * The cited page beside the chat: the PDF page with the passage boxed, or the passage in its
 * text when there is no page to draw. A side panel from 768px up, a full-screen sheet below.
 */
export default function LibraryViewerHost() {
  const open = useLibraryViewer();
  if (!open) {
    return null;
  }
  /* At the end of the document, so the Tab key reaches the panel after the chat, not before the
     whole app. */
  return createPortal(<LibraryViewer cite={open.cite} q={open.q} />, document.body);
}

function LibraryViewer({ cite, q }: { cite: string; q?: string }) {
  const localize = useLocalize();
  const closeRef = useRef<HTMLButtonElement>(null);
  const firstBoxRef = useRef<HTMLDivElement>(null);
  const page = useLibraryPageQuery(cite, q);
  const img = useLibraryPageImage(page.data?.image_url);

  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && libraryViewer.close();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [cite]);

  useEffect(() => {
    if (img.data) {
      firstBoxRef.current?.scrollIntoView({ block: 'center' });
    } else if (page.data && !page.data.image_url) {
      document
        .querySelector('[data-testid="library-viewer"] mark[data-first="true"]')
        ?.scrollIntoView({ block: 'center' });
    }
  }, [img.data, page.data]);

  const d = page.data;
  let where = d?.section || '';
  if (d?.page != null) {
    where = d.pages
      ? localize('com_library_page_of', { 0: d.page, 1: d.pages })
      : localize('com_library_cite_page', { 0: d.page });
  }
  let body: React.ReactNode;
  if (page.isLoading) {
    body = (
      <div className="flex h-full items-center justify-center">
        <Spinner />
      </div>
    );
  } else if (page.isError || !d) {
    body = (
      <p className="text-text-secondary p-4 text-sm" role="alert">
        {localize('com_library_page_error')}
      </p>
    );
  } else {
    body = <PageBody d={d} img={img.data} where={where} firstBoxRef={firstBoxRef} />;
  }

  return (
    <aside
      role="dialog"
      aria-modal="false"
      aria-label={localize('com_library_viewer')}
      data-testid="library-viewer"
      className="bg-surface-primary text-text-primary border-border-medium fixed inset-0 z-[70] flex flex-col shadow-2xl md:inset-y-0 md:start-auto md:end-0 md:w-[min(560px,48vw)] md:border-s"
    >
      <header className="border-border-light flex min-h-12 shrink-0 items-center gap-2 border-b px-3 py-2">
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-semibold" title={d?.title}>
            {d?.title ?? localize('com_library_viewer')}
          </div>
          <div className="text-text-secondary truncate text-xs">
            {[d?.author, where].filter(Boolean).join(' · ')}
          </div>
        </div>
        {d?.url ? (
          <a
            href={d.url}
            target="_blank"
            rel="noreferrer noopener"
            className="hover:bg-surface-hover inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-md"
            aria-label={localize('com_library_open_source')}
            title={localize('com_library_open_source')}
          >
            <ExternalLink className="h-4 w-4" aria-hidden="true" />
          </a>
        ) : null}
        <button
          ref={closeRef}
          type="button"
          onClick={() => libraryViewer.close()}
          className="hover:bg-surface-hover inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-md"
          aria-label={localize('com_ui_close')}
          data-testid="library-viewer-close"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </header>
      <div className="min-h-0 flex-1 overflow-auto p-3">{body}</div>
    </aside>
  );
}

function PageBody({
  d,
  img,
  where,
  firstBoxRef,
}: {
  d: LibraryPage;
  img?: string;
  where: string;
  firstBoxRef: React.RefObject<HTMLDivElement>;
}) {
  const localize = useLocalize();
  const text = markedText(d.text, d.highlights, d.terms);
  if (!d.image_url) {
    return (
      <div className="text-1sm mx-auto max-w-[680px] font-serif leading-relaxed whitespace-pre-wrap">
        {text}
      </div>
    );
  }
  /* The page box keeps the PDF page's proportions before the image arrives, so the boxes,
     placed in fractions of the page, land on the right words. */
  const aspect = { '--lib-aspect': d.aspect ? `1 / ${d.aspect}` : 'auto' } as React.CSSProperties;
  return (
    <>
      <div
        className="relative mx-auto aspect-(--lib-aspect) w-full max-w-[720px] bg-white shadow"
        style={aspect}
        data-testid="library-page-image"
      >
        {img ? (
          <img src={img} alt={where} className="block h-full w-full" />
        ) : (
          <div className="flex h-full items-center justify-center">
            <Spinner />
          </div>
        )}
        {img &&
          d.boxes.map(([x0, y0, x1, y1], i) => (
            <div
              key={i}
              ref={i === 0 ? firstBoxRef : undefined}
              data-testid="library-box"
              className="bg-status-warning-border/40 ring-status-warning-border/60 pointer-events-none absolute rounded-sm mix-blend-multiply ring-1"
              style={{
                left: `${x0 * 100}%`,
                top: `${y0 * 100}%`,
                width: `${(x1 - x0) * 100}%`,
                height: `${(y1 - y0) * 100}%`,
              }}
            />
          ))}
      </div>
      <details className="mt-3 text-sm">
        <summary className="text-text-secondary cursor-pointer select-none">
          {localize('com_library_page_text')}
        </summary>
        <div className="mt-2 font-serif leading-relaxed whitespace-pre-wrap">{text}</div>
      </details>
    </>
  );
}
