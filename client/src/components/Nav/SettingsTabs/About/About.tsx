import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import copy from 'copy-to-clipboard';
import { Constants, RoleCapability } from 'librechat-data-provider';
import { CopyButton } from '@librechat/chat/components';
import type { TStartupConfig } from 'librechat-data-provider';
import type { ReactNode } from 'react';
import { clientBuildInfo } from '~/lib/pwa/clientBuild';
import { androidApp } from '~/lib/androidApp';
import { useGetStartupConfig } from '~/data-provider';
import { getAppTitle } from '~/utils/documentTitle';
import { BRAND_MARK_URL } from '~/utils/brand';
import { useLocalize, useRoleCan } from '~/hooks';

const UNKNOWN_PLACEHOLDER = '—';

function formatBuildDate(raw: string | null | undefined): string {
  if (!raw) {
    return UNKNOWN_PLACEHOLDER;
  }
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) {
    return raw;
  }
  return date
    .toISOString()
    .replace('T', ' ')
    .replace(/\.\d{3}Z$/, ' UTC');
}

function buildDiagnosticsBlob(
  version: string,
  buildInfo: TStartupConfig['buildInfo'] | undefined,
): string {
  const lines: string[] = [
    `LibreChat version: ${version}`,
    `Commit: ${buildInfo?.commit ?? UNKNOWN_PLACEHOLDER}`,
    `Branch: ${buildInfo?.branch ?? UNKNOWN_PLACEHOLDER}`,
    `Build date: ${formatBuildDate(buildInfo?.buildDate)}`,
    `Client commit: ${clientBuildInfo.commit ?? UNKNOWN_PLACEHOLDER}`,
    `User agent: ${typeof navigator !== 'undefined' ? navigator.userAgent : UNKNOWN_PLACEHOLDER}`,
  ];
  return lines.join('\n');
}

function Row({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4 py-2.5 first:pt-0 last:pb-0">
      <dt className="text-text-secondary">{label}</dt>
      <dd className="text-text-primary text-end font-mono text-xs break-all">{value}</dd>
    </div>
  );
}

type UpdateState = 'idle' | 'checking' | 'current' | 'available' | 'failed';

/** Inside the Android app the download link leads nowhere: the app says its own version and
 *  asks itself for an update, which it offers in its banner. */
function AndroidAppRow({ app }: { app: NonNullable<ReturnType<typeof androidApp>> }) {
  const localize = useLocalize();
  const [state, setState] = useState<UpdateState>('idle');
  const [next, setNext] = useState<string | undefined>();
  const check = app.checkUpdate;

  const onCheck = useCallback(() => {
    if (!check) {
      return;
    }
    setState('checking');
    check().then(
      (result) => {
        setNext(result.versionName);
        setState(result.available ? 'available' : 'current');
      },
      () => setState('failed'),
    );
  }, [check]);

  const status: Record<Exclude<UpdateState, 'idle' | 'checking'>, string> = {
    current: localize('com_nav_about_android_current'),
    available: localize('com_nav_about_android_update_ready', { 0: next ?? '' }),
    failed: localize('com_nav_about_android_update_failed'),
  };

  let statusText = check ? '' : localize('com_nav_about_android_updates_auto');
  if (state !== 'idle' && state !== 'checking') {
    statusText = status[state];
  }

  return (
    <div
      data-testid="about-android-installed"
      className="border-border-light mt-4 flex flex-col items-start gap-3 border-t pt-4 sm:flex-row sm:items-center sm:justify-between sm:gap-4"
    >
      <div className="min-w-0 flex-1 text-xs">
        <p className="text-text-primary">
          {localize('com_nav_about_android_installed', { 0: app.version ?? UNKNOWN_PLACEHOLDER })}
        </p>
        <p className="text-text-secondary" role="status" aria-live="polite">
          {statusText}
        </p>
      </div>
      {check && (
        <button
          type="button"
          data-testid="about-android-check"
          onClick={onCheck}
          aria-busy={state === 'checking'}
          className="border-border-light bg-surface-secondary text-text-primary hover:bg-surface-tertiary inline-flex min-h-10 shrink-0 items-center gap-2 self-start rounded-lg border px-3 py-1.5 text-xs font-medium sm:self-auto"
        >
          {localize(
            state === 'checking' ? 'com_nav_about_android_checking' : 'com_nav_about_android_check',
          )}
        </button>
      )}
    </div>
  );
}

function About() {
  const localize = useLocalize();
  const { data: startupConfig } = useGetStartupConfig();
  const [isCopied, setIsCopied] = useState(false);
  const copyResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const app = useMemo(() => androidApp(), []);
  /* Build hashes, branches and diagnostics are for whoever maintains the deployment. */
  const technical = useRoleCan(RoleCapability.technicalDetails);
  const buildInfo = startupConfig?.buildInfo;
  const version: string = Constants.VERSION;
  /** The bundle answering for itself: a page left on an older build says so here, next to the
   *  commit the server is serving. */
  const clientBehindServer =
    !!buildInfo?.commit && !!clientBuildInfo.commit && buildInfo.commit !== clientBuildInfo.commit;

  const diagnosticsBlob = useMemo(
    () => buildDiagnosticsBlob(version, buildInfo),
    [version, buildInfo],
  );

  useEffect(
    () => () => {
      if (copyResetTimerRef.current) {
        clearTimeout(copyResetTimerRef.current);
      }
    },
    [],
  );

  const handleCopy = useCallback(() => {
    const succeeded = copy(diagnosticsBlob, { format: 'text/plain' });
    if (!succeeded) {
      return;
    }
    setIsCopied(true);
    if (copyResetTimerRef.current) {
      clearTimeout(copyResetTimerRef.current);
    }
    copyResetTimerRef.current = setTimeout(() => setIsCopied(false), 2000);
  }, [diagnosticsBlob]);

  return (
    <div className="text-text-primary flex flex-col text-sm">
      <div className="mb-2 flex items-center gap-2.5" data-testid="about-brand">
        <img src={BRAND_MARK_URL} alt="" className="size-8 shrink-0 object-contain" />
        <span className="text-base font-semibold">{getAppTitle()}</span>
      </div>
      <dl className="divide-border-light flex flex-col divide-y">
        <Row label={localize('com_nav_about_version')} value={version} />
        {technical && (
          <>
            <Row
              label={localize('com_nav_about_commit')}
              value={buildInfo?.commitShort ?? UNKNOWN_PLACEHOLDER}
            />
            <Row
              label={localize('com_nav_about_branch')}
              value={buildInfo?.branch ?? UNKNOWN_PLACEHOLDER}
            />
            <Row
              label={localize('com_nav_about_build_date')}
              value={formatBuildDate(buildInfo?.buildDate)}
            />
            <Row
              label={localize('com_nav_about_client_commit')}
              value={
                <span className="inline-flex items-center gap-2">
                  <span>{clientBuildInfo.commitShort ?? UNKNOWN_PLACEHOLDER}</span>
                  {clientBehindServer && (
                    <span className="text-text-warning">
                      {localize('com_nav_about_client_stale')}
                    </span>
                  )}
                </span>
              }
            />
          </>
        )}
      </dl>

      {app != null && <AndroidAppRow app={app} />}

      {app == null && startupConfig?.androidApp === true && (
        <div className="border-border-light mt-4 flex flex-col items-start gap-3 border-t pt-4 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
          <p className="text-text-secondary min-w-0 flex-1 text-xs">
            {localize('com_nav_about_android_app_description')}
          </p>
          <a
            href="/download/android"
            data-testid="about-android-app"
            className="border-border-light bg-surface-secondary text-text-primary hover:bg-surface-tertiary inline-flex min-h-10 shrink-0 items-center gap-2 self-start rounded-lg border px-3 py-1.5 text-xs font-medium sm:self-auto"
          >
            <img src={BRAND_MARK_URL} alt="" className="size-5 shrink-0 object-contain" />
            {localize('com_nav_about_android_app')}
          </a>
        </div>
      )}

      {technical && (
        <div className="border-border-light mt-4 flex flex-col items-start gap-3 border-t pt-4 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
          <p className="text-text-secondary min-w-0 flex-1 text-xs">
            {localize('com_nav_about_diagnostics_description')}
          </p>
          <CopyButton
            isCopied={isCopied}
            onClick={handleCopy}
            label={localize('com_nav_about_diagnostics_copy')}
            className="border-border-light bg-surface-secondary text-text-primary hover:bg-surface-tertiary ms-0 min-h-10 shrink-0 gap-2 self-start rounded-lg border px-3 py-1.5 text-xs font-medium sm:self-auto"
          />
          <span className="sr-only" role="status" aria-live="polite" aria-atomic="true">
            {isCopied ? localize('com_ui_copied') : ''}
          </span>
        </div>
      )}

      <a
        className="text-text-secondary mt-4 inline-flex items-center text-xs underline max-md:min-h-10"
        href="https://librechat.ai"
        target="_blank"
        rel="noreferrer"
        data-testid="about-based-on"
      >
        {localize('com_nav_about_based_on', { 0: getAppTitle(), 1: 'LibreChat' })}
      </a>
    </div>
  );
}

export default memo(About);
