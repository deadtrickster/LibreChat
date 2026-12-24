import { useCallback, useEffect, useRef, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { useSearchParams } from 'react-router-dom';
import { requestDeviceCode, pollDeviceToken } from './api';
import type { DeviceCode, DevicePoll } from './api';
import useDpadFocus from './useDpadFocus';
import type { TranslationKeys } from '~/hooks';
import { useLocalize } from '~/hooks';

type Phase = 'loading' | 'waiting' | 'signed_in' | 'denied' | 'expired' | 'error';

const MESSAGES: Partial<Record<Phase, TranslationKeys>> = {
  denied: 'com_auth_device_denied',
  expired: 'com_auth_device_expired',
  error: 'com_auth_device_error',
  signed_in: 'com_auth_device_signed_in',
};

const appUrl = (path: string) => new URL(path.replace(/^\//, ''), document.baseURI).href;

function remaining(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/**
 * The device side of sign-in by code: a big code and a QR for the phone, polled until the phone
 * approves, denies or the code expires. Readable across a room on a 1080p TV and usable with a
 * remote's arrow keys and OK button alone.
 */
export default function DeviceLoginScreen() {
  const localize = useLocalize();
  const [params] = useSearchParams();
  const rootRef = useRef<HTMLDivElement>(null);
  const newCodeRef = useRef<HTMLButtonElement>(null);
  const passwordRef = useRef<HTMLAnchorElement>(null);
  const [phase, setPhase] = useState<Phase>('loading');
  const [code, setCode] = useState<DeviceCode | null>(null);
  const [expiresAt, setExpiresAt] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const run = useRef(0);
  useDpadFocus(rootRef);

  const name = params.get('name') ?? undefined;
  const askedTtl = Number(params.get('ttl')) || undefined;

  const start = useCallback(async () => {
    const mine = ++run.current;
    setPhase('loading');
    setCode(null);
    try {
      const issued = await requestDeviceCode({ name, expires_in: askedTtl });
      if (mine !== run.current) {
        return;
      }
      setCode(issued);
      setExpiresAt(Date.now() + issued.expires_in * 1000);
      setPhase('waiting');
      let interval = issued.interval;
      const tick = async () => {
        if (mine !== run.current) {
          return;
        }
        const result: DevicePoll = await pollDeviceToken(issued.device_code).catch(
          (): DevicePoll => ({ kind: 'pending' }),
        );
        if (mine !== run.current) {
          return;
        }
        switch (result.kind) {
          case 'signed_in':
            setPhase('signed_in');
            window.location.replace(appUrl('/c/new'));
            return;
          case 'denied':
          case 'expired':
            setPhase(result.kind);
            return;
          case 'failed':
            setPhase('error');
            return;
          case 'slow_down':
            interval = result.interval;
            break;
          default:
            interval = result.interval ?? interval;
        }
        window.setTimeout(tick, interval * 1000);
      };
      window.setTimeout(tick, interval * 1000);
    } catch {
      if (mine === run.current) {
        setPhase('error');
      }
    }
  }, [name, askedTtl]);

  useEffect(() => {
    start();
    return () => {
      run.current += 1;
    };
  }, [start]);

  useEffect(() => {
    if (phase !== 'waiting') {
      return;
    }
    const timer = window.setInterval(() => {
      const t = Date.now();
      setNow(t);
      if (t >= expiresAt) {
        run.current += 1;
        setPhase('expired');
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [phase, expiresAt]);

  useEffect(() => {
    if (phase !== 'loading') {
      (newCodeRef.current ?? passwordRef.current)?.focus();
    }
  }, [phase]);

  const activateUrl = appUrl('/activate');
  const completeUrl = code ? appUrl(code.verification_uri_complete) : '';
  const shownHost = activateUrl.replace(/^https?:\/\//, '').replace(/\/$/, '');

  let status = localize('com_auth_device_loading');
  const messageKey = MESSAGES[phase];
  if (messageKey) {
    status = localize(messageKey);
  } else if (phase === 'waiting') {
    status = localize('com_auth_device_expires_in', { 0: remaining(expiresAt - now) });
  }

  return (
    <div
      ref={rootRef}
      data-testid="device-login"
      className="device-login bg-surface-primary text-text-primary flex min-h-dvh w-full items-center justify-center overflow-x-hidden"
    >
      <main className="device-login-main flex w-full max-w-screen-2xl flex-col items-center landscape:md:flex-row landscape:md:items-center landscape:md:justify-center">
        <section className="device-login-text flex min-w-0 flex-col items-center text-center landscape:md:items-start landscape:md:text-left">
          <h1 className="device-login-title leading-tight font-semibold">
            {localize('com_auth_device_title')}
          </h1>
          <p className="device-login-step text-text-secondary max-w-prose leading-snug">
            {localize('com_auth_device_step')}{' '}
            <span className="text-text-primary font-semibold break-words">{shownHost}</span>
          </p>
          <p
            data-testid="device-login-code"
            aria-label={localize('com_auth_device_code_label')}
            className="device-login-code font-mono leading-none font-bold whitespace-nowrap"
          >
            {code?.user_code ?? '····-····'}
          </p>
          <p
            role="status"
            aria-live="polite"
            data-testid="device-login-status"
            className="device-login-status text-text-secondary min-h-6"
          >
            {status}
          </p>
          <div className="device-login-actions flex flex-wrap items-center justify-center landscape:md:justify-start">
            {(phase === 'denied' || phase === 'expired' || phase === 'error') && (
              <button
                ref={newCodeRef}
                type="button"
                data-testid="device-login-new-code"
                onClick={start}
                className="device-login-action bg-surface-submit hover:bg-surface-submit-hover min-h-12 rounded-xl font-semibold text-white"
              >
                {localize('com_auth_device_new_code')}
              </button>
            )}
            <a
              href={appUrl('/login')}
              data-testid="device-login-password"
              ref={passwordRef}
              className="device-login-action border-border-medium text-text-primary hover:bg-surface-hover inline-flex min-h-12 items-center rounded-xl border-2"
            >
              {localize('com_auth_device_use_password')}
            </a>
          </div>
        </section>
        {code && phase === 'waiting' && (
          <figure className="device-login-qr-figure flex shrink-0 flex-col items-center">
            <div
              data-testid="device-login-qr"
              className="device-login-qr bg-surface-qr rounded-2xl"
            >
              <QRCodeSVG
                value={completeUrl}
                size={256}
                level="M"
                marginSize={2}
                bgColor="#ffffff"
                fgColor="#000000"
                title={localize('com_auth_device_qr_label')}
              />
            </div>
            <figcaption className="device-login-caption text-text-secondary">
              {localize('com_auth_device_qr_caption')}
            </figcaption>
          </figure>
        )}
      </main>
    </div>
  );
}
