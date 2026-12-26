import React, { useRef, useState } from 'react';
import { CheckCircle2, CloudOff, FileUp, Link2, Loader2, XCircle } from 'lucide-react';
import { useSearchParams } from 'react-router-dom';
import { Button } from '@librechat/client';
import type { FactCheck } from './api';
import type { QueuedShare } from './shareQueue';
import { enqueueShare, useShareQueue } from './shareQueue';
import { factCheck } from './api';
import OpenSidebar from '~/components/Chat/Menus/OpenSidebar';
import useDrawerViewport from '~/hooks/Nav/useDrawerViewport';
import { useDocumentTitle, useLocalize } from '~/hooks';
import VerdictBadge from './VerdictBadge';
import CiteChip from './CiteChip';

const ACCEPT =
  '.pdf,.epub,.html,.htm,.txt,.md,application/pdf,application/epub+zip,text/html,text/plain';

function ShareRow({ s }: { s: QueuedShare }) {
  const localize = useLocalize();
  const name = s.filename ?? s.url ?? '';
  const done = s.status === 'searchable';
  const failed = s.status === 'failed';
  const queued = s.status === 'queued';
  let icon = <Loader2 className="h-4 w-4 animate-spin" />;
  let line = localize('com_library_share_working', { 0: s.status });
  if (done) {
    icon = <CheckCircle2 className="text-status-success-strong h-4 w-4" />;
    line = localize('com_library_share_done', { 0: s.chunks ?? 0 });
  } else if (failed) {
    icon = <XCircle className="text-status-error-strong h-4 w-4" />;
    line = localize('com_library_share_failed', { 0: s.error ?? '' });
  } else if (queued) {
    icon = <CloudOff className="text-text-secondary h-4 w-4" />;
    line = localize('com_library_share_queued');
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
    </li>
  );
}

export default function LibraryView() {
  const localize = useLocalize();
  useDocumentTitle(`${localize('com_library_title')} | LibreChat`);
  const isSmallScreen = useDrawerViewport();
  const [params] = useSearchParams();
  const [url, setUrl] = useState(params.get('url') ?? params.get('text') ?? '');
  const [claim, setClaim] = useState('');
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState<FactCheck | null>(null);
  const [checkError, setCheckError] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const shares = useShareQueue();
  const validUrl = /^https?:\/\/\S+$/i.test(url.trim());

  const share = () => {
    if (validUrl) {
      void enqueueShare({ url: url.trim() });
      setUrl('');
    }
  };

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
    <div className="bg-surface-primary-alt text-text-primary flex h-full w-full min-w-0 flex-col">
      <header className="z-20 flex min-h-14 w-full shrink-0 items-center gap-2 px-3 py-2 md:px-6">
        {isSmallScreen && <OpenSidebar />}
        <h1 className="text-base font-semibold">{localize('com_library_title')}</h1>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-8 md:px-6">
        <div className="mx-auto grid w-full max-w-3xl grid-cols-1 gap-6">
          <section
            aria-labelledby="library-share-h"
            className="bg-surface-primary rounded-xl p-4 shadow-sm"
          >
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
            {shares.length > 0 ? (
              <ul className="mt-3" aria-label={localize('com_library_shares')}>
                {shares.map((s) => (
                  <ShareRow key={s.id} s={s} />
                ))}
              </ul>
            ) : null}
          </section>

          <section
            aria-labelledby="library-check-h"
            className="bg-surface-primary rounded-xl p-4 shadow-sm"
          >
            <h2 id="library-check-h" className="mb-1 text-sm font-semibold">
              {localize('com_library_factcheck')}
            </h2>
            <p className="text-text-secondary mb-3 text-xs">
              {localize('com_library_factcheck_hint')}
            </p>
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
                <Button
                  type="submit"
                  disabled={!claim.trim() || checking}
                  data-testid="library-check"
                >
                  {checking ? (
                    <Loader2 className="me-1 h-4 w-4 animate-spin" aria-hidden="true" />
                  ) : null}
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
        </div>
      </div>
    </div>
  );
}
