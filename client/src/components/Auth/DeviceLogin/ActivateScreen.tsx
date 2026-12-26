import { useCallback, useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { Spinner, disabledFillClasses } from '@librechat/client';
import { Navigate, useLocation, useSearchParams } from 'react-router-dom';
import { buildLoginRedirectUrl } from 'librechat-data-provider';
import type { TranslationKeys } from '~/hooks';
import { approveDevice, createDeviceAccount, denyDevice, failureOf, lookupDevice } from './api';
import type { DeviceAccount, DeviceLookup } from './api';
import { AuthContextProvider, useAuthContext } from '~/hooks/AuthContext';
import { useLocalize } from '~/hooks';

const FOCUS_RING =
  'outline-none focus-visible:ring-2 focus-visible:ring-link focus-visible:ring-offset-2 focus-visible:ring-offset-surface-primary';
const BUTTON = `inline-flex min-h-11 items-center justify-center rounded-xl px-5 text-base font-semibold ${FOCUS_RING}`;

const lookupErrors: Record<string, TranslationKeys> = {
  not_found: 'com_auth_activate_not_found',
  expired: 'com_auth_activate_expired',
  already_used: 'com_auth_activate_used',
  too_many_requests: 'com_auth_activate_rate_limited',
  account_not_allowed: 'com_auth_activate_not_allowed',
  role_not_allowed: 'com_auth_activate_role_not_allowed',
};

function errorKey(err: unknown): TranslationKeys {
  const { status, error } = failureOf(err);
  if (status === 429) {
    return lookupErrors.too_many_requests;
  }
  return (error && lookupErrors[error]) || 'com_auth_device_error';
}

/** "XXXX-XXXX" as the person types: letters only, upper case, the dash put in for them. */
function formatTyped(raw: string): string {
  const letters = raw
    .toUpperCase()
    .replace(/[^A-Z]/g, '')
    .slice(0, 8);
  return letters.length > 4 ? `${letters.slice(0, 4)}-${letters.slice(4)}` : letters;
}

function ago(iso: string, locale: string): string {
  const seconds = Math.round((Date.parse(iso) - Date.now()) / 1000);
  const fmt = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
  return Math.abs(seconds) < 60
    ? fmt.format(seconds, 'second')
    : fmt.format(Math.round(seconds / 60), 'minute');
}

type Step =
  | { kind: 'enter' }
  | { kind: 'checking' }
  | { kind: 'confirm'; found: DeviceLookup }
  | { kind: 'approved'; account: DeviceAccount }
  | { kind: 'denied' };

function Activate() {
  const localize = useLocalize();
  const [params, setParams] = useSearchParams();
  const fromLink = formatTyped(params.get('code') ?? '');
  const [typed, setTyped] = useState(fromLink);
  const [code, setCode] = useState(fromLink.length === 9 ? fromLink : '');
  const [step, setStep] = useState<Step>(code ? { kind: 'checking' } : { kind: 'enter' });
  const [error, setError] = useState<TranslationKeys | null>(null);
  const [busy, setBusy] = useState(false);
  const [accountId, setAccountId] = useState<string>('');
  const [newName, setNewName] = useState('');
  const [newRole, setNewRole] = useState('');
  const locale = typeof navigator !== 'undefined' ? navigator.language : 'en';

  const check = useCallback(async (userCode: string) => {
    setStep({ kind: 'checking' });
    setError(null);
    try {
      const found = await lookupDevice(userCode);
      setAccountId(found.account.id);
      setStep({ kind: 'confirm', found });
    } catch (err) {
      setError(errorKey(err));
      setStep({ kind: 'enter' });
    }
  }, []);

  useEffect(() => {
    if (code) {
      check(code);
    }
  }, [code, check]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (typed.length !== 9) {
      setError('com_auth_activate_code_short');
      return;
    }
    setParams({ code: typed }, { replace: true });
    if (typed === code) {
      check(typed);
    } else {
      setCode(typed);
    }
  };

  const decide = async (approve: boolean) => {
    setBusy(true);
    setError(null);
    try {
      if (approve) {
        const { account } = await approveDevice(code, accountId || undefined);
        setStep({ kind: 'approved', account });
      } else {
        await denyDevice(code);
        setStep({ kind: 'denied' });
      }
    } catch (err) {
      setError(errorKey(err));
    } finally {
      setBusy(false);
    }
  };

  const addAccount = async () => {
    if (step.kind !== 'confirm' || !newName.trim()) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const { account } = await createDeviceAccount(newName.trim(), newRole || undefined);
      const accounts = [...(step.found.accounts ?? []), account];
      setStep({ kind: 'confirm', found: { ...step.found, accounts } });
      setAccountId(account.id);
      setNewName('');
    } catch (err) {
      setError(errorKey(err));
    } finally {
      setBusy(false);
    }
  };

  const accountLabel = (a: DeviceAccount) => {
    if (a.kind === 'self') {
      return localize('com_auth_activate_as_self', { 0: a.name });
    }
    if (a.kind === 'device') {
      return localize('com_auth_activate_as_device', { 0: a.name });
    }
    return a.email ? `${a.name} (${a.email})` : a.name;
  };

  return (
    <div
      data-testid="activate"
      className="bg-surface-primary text-text-primary flex min-h-dvh w-full justify-center overflow-x-hidden px-4 py-8 sm:items-center"
    >
      <main className="flex w-full max-w-md flex-col gap-5">
        <h1 className="text-2xl font-semibold">{localize('com_auth_activate_title')}</h1>

        {error && (
          <p
            role="alert"
            data-testid="activate-error"
            className="border-alert-error-border bg-alert-error-fill rounded-xl border px-4 py-3 text-sm"
          >
            {localize(error)}
          </p>
        )}

        {step.kind === 'enter' && (
          <form onSubmit={submit} className="flex flex-col gap-3" noValidate>
            <label htmlFor="activate-code" className="text-text-secondary text-sm">
              {localize('com_auth_activate_enter')}
            </label>
            <input
              id="activate-code"
              data-testid="activate-code-input"
              value={typed}
              onChange={(e) => setTyped(formatTyped(e.target.value))}
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              inputMode="text"
              placeholder="XXXX-XXXX"
              className={`border-border-medium bg-surface-secondary w-full min-w-0 rounded-xl border px-4 py-3 text-center font-mono text-2xl tracking-widest ${FOCUS_RING}`}
            />
            <button
              type="submit"
              data-testid="activate-continue"
              className={`bg-surface-submit hover:bg-surface-submit-hover text-white ${BUTTON}`}
            >
              {localize('com_auth_activate_continue')}
            </button>
          </form>
        )}

        {step.kind === 'checking' && (
          <p role="status" className="text-text-secondary flex items-center gap-2 text-sm">
            <Spinner className="size-4" />
            {localize('com_auth_activate_checking')}
          </p>
        )}

        {step.kind === 'confirm' && (
          <>
            <section
              data-testid="activate-device"
              className="border-border-light bg-surface-secondary flex flex-col gap-1 rounded-2xl border p-4"
            >
              <p className="text-lg font-semibold break-words">
                {step.found.device.name ?? localize('com_auth_activate_unnamed')}
              </p>
              {step.found.device.userAgent && (
                <p className="text-text-secondary text-sm break-words">
                  {step.found.device.userAgent}
                </p>
              )}
              <p className="text-text-secondary text-sm">
                {localize('com_auth_activate_asked', {
                  0: ago(step.found.device.createdAt, locale),
                })}
              </p>
              <p className="mt-2 text-sm">
                {localize('com_auth_activate_match')}{' '}
                <span data-testid="activate-code" className="font-mono font-bold tracking-wider">
                  {code}
                </span>
              </p>
            </section>

            {step.found.canChoose && step.found.accounts ? (
              <fieldset className="flex min-w-0 flex-col gap-2" data-testid="activate-accounts">
                <legend className="text-text-secondary mb-1 text-sm">
                  {localize('com_auth_activate_choose')}
                </legend>
                {step.found.accounts.map((a) => (
                  <label
                    key={a.id}
                    className="border-border-light has-[:checked]:border-link flex min-h-11 min-w-0 cursor-pointer items-center gap-3 rounded-xl border px-3 py-2"
                  >
                    {/* The whole row is the target; the dot only shows the choice and the focus. */}
                    <input
                      type="radio"
                      name="activate-account"
                      value={a.id}
                      checked={accountId === a.id}
                      onChange={() => setAccountId(a.id)}
                      className="peer sr-only"
                    />
                    <span
                      aria-hidden="true"
                      className="border-border-medium peer-checked:border-link peer-focus-visible:ring-link peer-focus-visible:ring-offset-surface-primary size-5 shrink-0 rounded-full border-2 peer-checked:border-4 peer-focus-visible:ring-2 peer-focus-visible:ring-offset-2"
                    />
                    <span className="min-w-0 break-words">{accountLabel(a)}</span>
                  </label>
                ))}
                <div className="flex min-w-0 flex-col gap-2">
                  <input
                    data-testid="activate-new-account"
                    aria-label={localize('com_auth_activate_new_account')}
                    placeholder={localize('com_auth_activate_new_account')}
                    value={newName}
                    maxLength={60}
                    onChange={(e) => setNewName(e.target.value)}
                    className={`border-border-medium bg-surface-secondary min-h-11 w-full min-w-0 rounded-xl border px-3 ${FOCUS_RING}`}
                  />
                  <div className="flex min-w-0 gap-2">
                    <select
                      data-testid="activate-new-account-role"
                      aria-label={localize('com_auth_activate_new_account_role')}
                      value={newRole || step.found.defaultRole || ''}
                      onChange={(e) => setNewRole(e.target.value)}
                      className={`border-border-medium bg-surface-secondary min-h-11 min-w-0 flex-1 rounded-xl border px-3 ${FOCUS_RING}`}
                    >
                      {(step.found.roles ?? []).map((r) => (
                        <option key={r} value={r}>
                          {r}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      data-testid="activate-create-account"
                      disabled={busy || !newName.trim()}
                      onClick={addAccount}
                      className={`border-border-medium hover:bg-surface-hover shrink-0 border disabled:opacity-50 ${disabledFillClasses} ${BUTTON}`}
                    >
                      {localize('com_auth_activate_create')}
                    </button>
                  </div>
                </div>
              </fieldset>
            ) : (
              <p className="text-sm" data-testid="activate-as">
                {localize('com_auth_activate_signs_in_as', {
                  0: step.found.account.email
                    ? `${step.found.account.name} (${step.found.account.email})`
                    : step.found.account.name,
                })}
              </p>
            )}

            <div className="flex flex-wrap gap-3">
              <button
                type="button"
                data-testid="activate-approve"
                disabled={busy}
                onClick={() => decide(true)}
                className={`bg-surface-submit hover:bg-surface-submit-hover flex-1 text-white disabled:opacity-50 ${disabledFillClasses} ${BUTTON}`}
              >
                {localize('com_auth_activate_approve')}
              </button>
              <button
                type="button"
                data-testid="activate-deny"
                disabled={busy}
                onClick={() => decide(false)}
                className={`border-border-medium hover:bg-surface-hover flex-1 border disabled:opacity-50 ${disabledFillClasses} ${BUTTON}`}
              >
                {localize('com_auth_activate_deny')}
              </button>
            </div>
          </>
        )}

        {step.kind === 'approved' && (
          <p role="status" data-testid="activate-done" className="text-base">
            {localize('com_auth_activate_approved', { 0: step.account.name })}
          </p>
        )}
        {step.kind === 'denied' && (
          <p role="status" data-testid="activate-done" className="text-base">
            {localize('com_auth_activate_denied')}
          </p>
        )}
      </main>
    </div>
  );
}

function SignedIn() {
  const { isAuthenticated, isAuthReady, user } = useAuthContext();
  const location = useLocation();
  const key = useMemo(() => user?.id ?? '', [user?.id]);
  if (!isAuthReady || (isAuthenticated && !user?.id)) {
    return (
      <div className="flex min-h-dvh items-center justify-center">
        <Spinner className="size-5" />
      </div>
    );
  }
  if (!isAuthenticated) {
    return <Navigate to={buildLoginRedirectUrl(location.pathname, location.search)} replace />;
  }
  return <Activate key={key} />;
}

/** The phone side: a signed-in person confirms which device may sign in, and as whom. */
export default function ActivateScreen() {
  return (
    <AuthContextProvider>
      <SignedIn />
    </AuthContextProvider>
  );
}
