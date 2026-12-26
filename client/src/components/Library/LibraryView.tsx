import React, { useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  CloudOff,
  ExternalLink,
  FileUp,
  Link2,
  Loader2,
  RotateCcw,
  Search,
  X,
  XCircle,
} from 'lucide-react';
import { useSearchParams } from 'react-router-dom';
import { Button } from '@librechat/client';
import { RoleCapability } from 'librechat-data-provider';
import type { FactCheck, LibraryBase, LibraryBook, LibraryHit } from './api';
import type { QueuedShare } from './shareQueue';
import {
  factCheck,
  useLibraryBasesQuery,
  useLibraryBooksQuery,
  useLibraryEnabledQuery,
  useLibrarySearchQuery,
} from './api';
import { canRetry, enqueueShare, removeShare, retryShare, useShareQueue } from './shareQueue';
import { excerpt, pagesOf } from './excerpt';
import { libraryViewer } from './store';
import OpenSidebar from '~/components/Chat/Menus/OpenSidebar';
import useDrawerViewport from '~/hooks/Nav/useDrawerViewport';
import { useDocumentTitle, useLocalize, useRoleCan } from '~/hooks';
import VerdictBadge from './VerdictBadge';
import CiteChip from './CiteChip';
import { cn } from '~/utils';

const ACCEPT =
  '.pdf,.epub,.html,.htm,.txt,.md,application/pdf,application/epub+zip,text/html,text/plain';

type Tab = 'books' | 'shares' | 'tools';
const TABS = [
  { id: 'books', label: 'com_library_tab_books' },
  { id: 'shares', label: 'com_library_tab_shares' },
  { id: 'tools', label: 'com_library_tab_tools' },
] as const satisfies readonly { id: Tab; label: string }[];

const compact = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 });

/** A spine colour per category, so a shelf reads at a glance without covers. */
const SPINES = [
  'bg-status-info-subtle text-text-primary',
  'bg-status-success-subtle text-text-primary',
  'bg-status-warning-subtle text-text-primary',
  'bg-status-error-subtle text-text-primary',
  'bg-status-neutral-subtle text-text-primary',
];
const spineOf = (key = '') =>
  SPINES[Array.from(key).reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % SPINES.length];

const card = 'bg-surface-primary rounded-xl p-4 shadow-sm';

function BookRow({ b }: { b: LibraryBook }) {
  const localize = useLocalize();
  const pages = pagesOf(b.chars);
  const facts = [
    b.format?.toUpperCase(),
    b.year != null ? String(b.year) : null,
    pages === 1 ? localize('com_library_pages_one') : null,
    pages != null && pages > 1
      ? localize('com_library_pages_about', { 0: compact.format(pages) })
      : null,
    b.lang?.toUpperCase(),
  ].filter(Boolean);
  return (
    <li
      data-testid="library-book"
      data-book={b.id}
      className="border-border-light flex min-w-0 items-start gap-3 border-b py-3 last:border-b-0"
    >
      <span
        aria-hidden="true"
        className={cn(
          'flex h-12 w-9 shrink-0 items-center justify-center rounded-sm text-base font-semibold',
          spineOf(b.category ?? b.base),
        )}
      >
        {(b.title.trim()[0] ?? '?').toUpperCase()}
      </span>
      <div className="min-w-0 flex-1">
        <div className="line-clamp-2 text-sm font-medium break-words">{b.title}</div>
        {b.author ? <div className="text-text-secondary truncate text-xs">{b.author}</div> : null}
        <div className="text-text-secondary mt-0.5 flex flex-wrap gap-x-2 text-xs">
          {b.category ? <span>{b.category}</span> : null}
          {facts.map((f) => (
            <span key={f}>{f}</span>
          ))}
        </div>
      </div>
    </li>
  );
}

/**
 * One picker, not a chip row: the family sees two dozen collections, which a phone could only
 * show as a row scrolled out of view.
 */
function BasePicker({
  bases,
  value,
  onChange,
}: {
  bases: LibraryBase[];
  value: string;
  onChange: (b: string) => void;
}) {
  const localize = useLocalize();
  return (
    <div className="flex min-w-0 items-center gap-2">
      <label htmlFor="library-base" className="text-text-secondary shrink-0 text-sm">
        {localize('com_library_collection')}
      </label>
      <select
        id="library-base"
        data-testid="library-base"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="border-border-medium bg-surface-primary text-text-primary min-h-10 min-w-0 flex-1 rounded-lg border px-2 text-sm"
      >
        <option value="">{localize('com_library_all')}</option>
        {bases.map((b) => (
          <option key={b.base} value={b.base}>
            {`${b.base} · ${compact.format(b.chunks)}`}
          </option>
        ))}
      </select>
    </div>
  );
}

function BooksPanel({
  base,
  setBase,
  onSearchIn,
}: {
  base: string;
  setBase: (b: string) => void;
  onSearchIn: () => void;
}) {
  const localize = useLocalize();
  const [filter, setFilter] = useState('');
  const bases = useLibraryBasesQuery();
  const books = useLibraryBooksQuery({ query: filter.trim(), base });
  const rows = useMemo(() => books.data?.pages.flatMap((p) => p.books) ?? [], [books.data]);
  const total = books.data?.pages[0]?.total ?? 0;
  const chosen = bases.data?.bases.find((b) => b.base === base);

  let list: React.ReactNode;
  if (books.isLoading) {
    list = (
      <div className="flex justify-center py-6" role="status">
        <Loader2 className="h-5 w-5 animate-spin" aria-label={localize('com_ui_loading')} />
      </div>
    );
  } else if (books.isError) {
    list = (
      <p role="alert" className="text-status-error-strong py-4 text-sm">
        {localize('com_library_load_error')}
      </p>
    );
  } else if (rows.length === 0) {
    list = (
      <div className="py-4 text-sm" data-testid="library-books-empty">
        <p className="text-text-secondary">
          {base && !filter
            ? localize('com_library_no_books_here')
            : localize('com_library_no_books')}
        </p>
        {base ? (
          <Button variant="outline" className="mt-2" onClick={onSearchIn}>
            <Search className="me-1 h-4 w-4" aria-hidden="true" />
            {localize('com_library_search_in', { 0: base })}
          </Button>
        ) : null}
      </div>
    );
  } else {
    list = (
      <>
        <p className="text-text-secondary mt-2 text-xs" data-testid="library-books-count">
          {localize('com_library_books_count', { 0: rows.length, 1: total })}
        </p>
        <ul
          className="grid grid-cols-1 gap-x-6 md:grid-cols-2"
          aria-label={localize('com_library_tab_books')}
        >
          {rows.map((b) => (
            <BookRow key={b.id} b={b} />
          ))}
        </ul>
        {books.hasNextPage ? (
          <div className="mt-3 flex justify-center">
            <Button
              variant="outline"
              data-testid="library-books-more"
              disabled={books.isFetchingNextPage}
              onClick={() => void books.fetchNextPage()}
            >
              {books.isFetchingNextPage ? (
                <Loader2 className="me-1 h-4 w-4 animate-spin" aria-hidden="true" />
              ) : null}
              {localize('com_library_more')}
            </Button>
          </div>
        ) : null}
      </>
    );
  }

  return (
    <section aria-label={localize('com_library_tab_books')} className={card}>
      {bases.data ? <BasePicker bases={bases.data.bases} value={base} onChange={setBase} /> : null}
      {chosen?.description ? (
        <p className="text-text-secondary mt-2 text-xs" data-testid="library-base-about">
          {chosen.description}
        </p>
      ) : null}
      <label className="sr-only" htmlFor="library-book-filter">
        {localize('com_library_filter_books')}
      </label>
      <input
        id="library-book-filter"
        data-testid="library-book-filter"
        type="search"
        value={filter}
        placeholder={localize('com_library_filter_books')}
        onChange={(e) => setFilter(e.target.value)}
        className="border-border-medium bg-surface-primary mt-3 min-h-10 w-full rounded-lg border px-3 text-sm"
      />
      {list}
    </section>
  );
}

function Hit({ h, query }: { h: LibraryHit; query: string }) {
  const localize = useLocalize();
  const where = [
    h.base,
    h.page != null ? localize('com_library_cite_page', { 0: h.page }) : h.section,
  ].filter(Boolean);
  return (
    <li
      data-testid="library-hit"
      data-cite={h.cite_id}
      className="border-border-light border-b py-3 last:border-b-0"
    >
      <div className="flex min-w-0 items-start gap-2">
        <button
          type="button"
          onClick={() => libraryViewer.open(h.cite_id, query)}
          className="min-h-10 min-w-0 flex-1 text-start"
          data-testid="library-hit-open"
        >
          <span className="block text-sm font-medium break-words hover:underline">{h.title}</span>
          <span className="text-text-secondary block text-xs">{where.join(' · ')}</span>
        </button>
        {h.url ? (
          <a
            href={h.url}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={localize('com_library_open_source')}
            title={localize('com_library_open_source')}
            className="text-text-secondary hover:bg-surface-hover flex h-10 w-10 shrink-0 items-center justify-center rounded-lg"
          >
            <ExternalLink className="h-4 w-4" aria-hidden="true" />
          </a>
        ) : null}
      </div>
      <p
        className="text-text-primary mt-1 text-sm leading-relaxed break-words"
        data-testid="library-hit-text"
      >
        {excerpt(h.text, query, h.title).map((p, i) =>
          p.hit ? (
            <mark key={i} className="bg-status-warning-subtle text-inherit">
              {p.text}
            </mark>
          ) : (
            <React.Fragment key={i}>{p.text}</React.Fragment>
          ),
        )}
      </p>
    </li>
  );
}

function Results({
  query,
  base,
  onClear,
  onEverywhere,
}: {
  query: string;
  base: string;
  onClear: () => void;
  onEverywhere: () => void;
}) {
  const localize = useLocalize();
  const search = useLibrarySearchQuery(query, base);
  const hits = search.data?.results ?? [];
  let body: React.ReactNode;
  if (search.isLoading) {
    body = (
      <div className="flex justify-center py-6" role="status">
        <Loader2 className="h-5 w-5 animate-spin" aria-label={localize('com_ui_loading')} />
      </div>
    );
  } else if (search.isError) {
    body = (
      <p role="alert" className="text-status-error-strong py-4 text-sm">
        {localize('com_library_load_error')}
      </p>
    );
  } else if (hits.length === 0) {
    body = (
      <p className="text-text-secondary py-4 text-sm" data-testid="library-no-hits">
        {localize('com_library_no_hits')}
      </p>
    );
  } else {
    body = (
      <ul aria-label={localize('com_library_results')}>
        {hits.map((h) => (
          <Hit key={h.cite_id} h={h} query={query} />
        ))}
      </ul>
    );
  }
  return (
    <section
      aria-label={localize('com_library_results')}
      className={card}
      data-testid="library-results"
    >
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="min-w-0 flex-1 text-sm font-semibold break-words">
          {base
            ? localize('com_library_results_in', { 0: query, 1: base })
            : localize('com_library_results_for', { 0: query })}
        </h2>
        {base ? (
          <Button variant="ghost" onClick={onEverywhere} data-testid="library-search-everywhere">
            {localize('com_library_everywhere')}
          </Button>
        ) : null}
        <Button variant="outline" onClick={onClear} data-testid="library-search-clear">
          {localize('com_library_back_to_browse')}
        </Button>
      </div>
      {body}
    </section>
  );
}

function ShareRow({ s }: { s: QueuedShare }) {
  const localize = useLocalize();
  const name = s.filename ?? s.url ?? '';
  const done = s.status === 'searchable';
  const failed = s.status === 'failed';
  const offline = s.status === 'queued' && !s.job;
  let icon = <Loader2 className="h-4 w-4 animate-spin" />;
  let line = localize('com_library_share_working', { 0: s.status });
  if (done) {
    icon = <CheckCircle2 className="text-status-success-strong h-4 w-4" />;
    line = localize('com_library_share_done', { 0: s.chunks ?? 0 });
  } else if (failed) {
    icon = <XCircle className="text-status-error-strong h-4 w-4" />;
    line = localize('com_library_share_failed', { 0: s.error ?? '' });
  } else if (offline) {
    icon = <CloudOff className="text-text-secondary h-4 w-4" />;
    line = localize('com_library_share_queued');
  } else if (s.status === 'queued') {
    line = localize('com_library_share_waiting');
  }
  return (
    <li
      data-testid="library-share"
      data-status={s.status}
      className="border-border-light flex items-start gap-2 border-b py-2 last:border-b-0"
    >
      <span className="mt-0.5 shrink-0" aria-hidden="true">
        {icon}
      </span>
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm" title={name}>
          {name}
        </div>
        <div className="text-text-secondary text-xs" role="status">
          {line}
        </div>
      </div>
      {canRetry(s) ? (
        <button
          type="button"
          data-testid="library-share-retry"
          aria-label={localize('com_library_retry_share', { 0: name })}
          title={localize('com_library_retry')}
          onClick={() => void retryShare(s.id)}
          className="text-text-secondary hover:bg-surface-hover flex h-10 w-10 shrink-0 items-center justify-center rounded-lg"
        >
          <RotateCcw className="h-4 w-4" aria-hidden="true" />
        </button>
      ) : null}
      {done || failed ? (
        <button
          type="button"
          data-testid="library-share-remove"
          aria-label={localize('com_library_remove_share', { 0: name })}
          title={localize('com_library_remove')}
          onClick={() => void removeShare(s.id)}
          className="text-text-secondary hover:bg-surface-hover flex h-10 w-10 shrink-0 items-center justify-center rounded-lg"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      ) : null}
    </li>
  );
}

function SharesPanel({ initialUrl, shares }: { initialUrl: string; shares: QueuedShare[] }) {
  const localize = useLocalize();
  const [url, setUrl] = useState(initialUrl);
  const fileRef = useRef<HTMLInputElement>(null);
  const validUrl = /^https?:\/\/\S+$/i.test(url.trim());

  const share = () => {
    if (validUrl) {
      void enqueueShare({ url: url.trim() });
      setUrl('');
    }
  };

  return (
    <section aria-labelledby="library-share-h" className={card}>
      <h2 id="library-share-h" className="mb-1 text-sm font-semibold">
        {localize('com_library_share')}
      </h2>
      <p className="text-text-secondary mb-3 text-xs">{localize('com_library_share_hint')}</p>
      <form
        className="flex flex-wrap gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          share();
        }}
      >
        <label className="sr-only" htmlFor="library-url">
          {localize('com_library_share_url')}
        </label>
        <div className="border-border-medium bg-surface-primary focus-within:ring-border-heavy flex min-w-0 flex-[1_1_14rem] items-center gap-2 rounded-lg border px-2 focus-within:ring-2">
          <Link2 className="text-text-secondary h-4 w-4 shrink-0" aria-hidden="true" />
          <input
            id="library-url"
            data-testid="library-url"
            type="url"
            inputMode="url"
            placeholder="https://"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            className="min-h-10 min-w-0 flex-1 bg-transparent py-2 text-sm outline-none"
          />
        </div>
        <Button type="submit" disabled={!validUrl} data-testid="library-share-url">
          {localize('com_library_share_button')}
        </Button>
        <Button
          type="button"
          variant="outline"
          onClick={() => fileRef.current?.click()}
          data-testid="library-share-file"
        >
          <FileUp className="me-1 h-4 w-4" aria-hidden="true" />
          {localize('com_library_share_file')}
        </Button>
        <input
          ref={fileRef}
          type="file"
          accept={ACCEPT}
          className="hidden"
          data-testid="library-file-input"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) {
              void enqueueShare({ file: f });
            }
            e.target.value = '';
          }}
        />
      </form>
      <h3 className="mt-4 text-xs font-semibold">{localize('com_library_my_shares')}</h3>
      {shares.length > 0 ? (
        <ul className="mt-1" aria-label={localize('com_library_shares')}>
          {shares.map((s) => (
            <ShareRow key={s.id} s={s} />
          ))}
        </ul>
      ) : (
        <p className="text-text-secondary mt-1 text-xs" data-testid="library-no-shares">
          {localize('com_library_no_shares')}
        </p>
      )}
    </section>
  );
}

function FactCheckCard() {
  const localize = useLocalize();
  const [claim, setClaim] = useState('');
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState<FactCheck | null>(null);
  const [checkError, setCheckError] = useState(false);

  const check = async () => {
    if (!claim.trim()) {
      return;
    }
    setChecking(true);
    setCheckError(false);
    setResult(null);
    try {
      setResult(await factCheck(claim.trim()));
    } catch {
      setCheckError(true);
    } finally {
      setChecking(false);
    }
  };

  return (
    <section aria-labelledby="library-check-h" className={card}>
      <h2 id="library-check-h" className="mb-1 text-sm font-semibold">
        {localize('com_library_factcheck')}
      </h2>
      <p className="text-text-secondary mb-3 text-xs">{localize('com_library_factcheck_hint')}</p>
      <form
        className="grid grid-cols-1 gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void check();
        }}
      >
        <label className="sr-only" htmlFor="library-claim">
          {localize('com_library_claim')}
        </label>
        <textarea
          id="library-claim"
          data-testid="library-claim"
          rows={3}
          value={claim}
          onChange={(e) => setClaim(e.target.value)}
          className="border-border-medium bg-surface-primary w-full resize-y rounded-lg border p-2 text-sm"
        />
        <div>
          <Button type="submit" disabled={!claim.trim() || checking} data-testid="library-check">
            {checking ? <Loader2 className="me-1 h-4 w-4 animate-spin" aria-hidden="true" /> : null}
            {localize('com_library_check_button')}
          </Button>
        </div>
      </form>
      {checkError ? (
        <p role="alert" className="text-status-error-strong mt-3 text-sm">
          {localize('com_library_check_error')}
        </p>
      ) : null}
      {result ? (
        <div className="mt-4 grid gap-2" data-testid="library-result">
          <p className="text-sm">
            <VerdictBadge verdict={result.verdict} />
            {result.reason}
          </p>
          {result.evidence.map((e) => (
            <blockquote
              key={`${e.n}-${e.cite_id}`}
              className="border-border-medium border-s-2 ps-3 text-sm"
            >
              “{e.quote}”
              <CiteChip cite={e.cite_id} />
              <div className="text-text-secondary text-xs">{e.title}</div>
            </blockquote>
          ))}
        </div>
      ) : null}
    </section>
  );
}

export default function LibraryView() {
  const localize = useLocalize();
  useDocumentTitle(`${localize('com_library_title')} | LibreChat`);
  const isSmallScreen = useDrawerViewport();
  /* A child's account reads nothing under 14px; the operator keeps the denser page. */
  const technical = useRoleCan(RoleCapability.technicalDetails);
  /* A role whose shares have no quarantine base gets no shares tab. */
  const sharing = useLibraryEnabledQuery().data?.share !== false;
  const tabs = sharing ? TABS : TABS.filter((t) => t.id !== 'shares');
  const [params] = useSearchParams();
  const shared = params.get('url') ?? params.get('text') ?? '';
  const [tab, setTab] = useState<Tab>(shared && sharing ? 'shares' : 'books');
  const [draft, setDraft] = useState('');
  const [query, setQuery] = useState('');
  const [base, setBase] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);
  /* Read here, not in the tab: queued shares go out and in-flight ones are polled on any tab. */
  const shares = useShareQueue();
  const working = shares.filter((s) => s.status !== 'searchable' && s.status !== 'failed').length;

  const clear = () => {
    setQuery('');
    setDraft('');
  };

  return (
    <div
      data-testid="library-view"
      className={cn(
        'bg-surface-primary-alt text-text-primary flex h-full w-full min-w-0 flex-col',
        !technical && '[&_.text-xs]:text-sm',
      )}
    >
      <header className="z-20 flex min-h-14 w-full shrink-0 items-center gap-2 px-3 py-2 md:px-6">
        {isSmallScreen && <OpenSidebar />}
        <h1 className="text-base font-semibold">{localize('com_library_title')}</h1>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-8 md:px-6">
        <div className="mx-auto grid w-full max-w-3xl grid-cols-1 gap-4">
          <form
            role="search"
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              setQuery(draft.trim());
            }}
          >
            <label className="sr-only" htmlFor="library-search">
              {localize('com_library_search')}
            </label>
            <div className="border-border-medium bg-surface-primary focus-within:ring-border-heavy flex min-w-0 flex-1 items-center gap-2 rounded-lg border px-3 focus-within:ring-2">
              <Search className="text-text-secondary h-4 w-4 shrink-0" aria-hidden="true" />
              <input
                ref={searchRef}
                id="library-search"
                data-testid="library-search"
                type="search"
                enterKeyHint="search"
                value={draft}
                placeholder={
                  base
                    ? localize('com_library_search_in', { 0: base })
                    : localize('com_library_search_placeholder')
                }
                onChange={(e) => {
                  setDraft(e.target.value);
                  if (e.target.value === '') {
                    setQuery('');
                  }
                }}
                className="min-h-11 min-w-0 flex-1 bg-transparent text-base outline-none md:text-sm"
              />
            </div>
            <Button type="submit" disabled={!draft.trim()} data-testid="library-search-go">
              {localize('com_library_search_button')}
            </Button>
          </form>

          {query ? (
            <Results query={query} base={base} onClear={clear} onEverywhere={() => setBase('')} />
          ) : (
            <>
              <div
                role="tablist"
                aria-label={localize('com_library_title')}
                className="bg-surface-secondary flex gap-1 rounded-lg p-1"
              >
                {tabs.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    role="tab"
                    id={`library-tab-${t.id}`}
                    data-testid={`library-tab-${t.id}`}
                    aria-selected={tab === t.id}
                    aria-controls={`library-panel-${t.id}`}
                    onClick={() => setTab(t.id)}
                    className={cn(
                      'min-h-10 flex-1 rounded-md px-2 text-sm',
                      tab === t.id
                        ? 'bg-surface-primary text-text-primary font-medium shadow-sm'
                        : 'text-text-secondary hover:text-text-primary',
                    )}
                  >
                    {localize(t.label)}
                    {t.id === 'shares' && working > 0 ? (
                      <span
                        className="bg-surface-tertiary ms-1.5 rounded-full px-1.5 text-xs"
                        data-testid="library-shares-working"
                      >
                        {working}
                      </span>
                    ) : null}
                  </button>
                ))}
              </div>
              <div
                role="tabpanel"
                id={`library-panel-${tab}`}
                aria-labelledby={`library-tab-${tab}`}
              >
                {tab === 'books' ? (
                  <BooksPanel
                    base={base}
                    setBase={setBase}
                    onSearchIn={() => searchRef.current?.focus()}
                  />
                ) : null}
                {tab === 'shares' && sharing ? (
                  <SharesPanel initialUrl={shared} shares={shares} />
                ) : null}
                {tab === 'tools' ? <FactCheckCard /> : null}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
