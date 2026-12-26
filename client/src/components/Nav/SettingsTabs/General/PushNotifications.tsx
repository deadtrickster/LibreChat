import { useEffect, useMemo, useState } from 'react';
import { Button, Switch } from '@librechat/client';
import { RoleCapability } from 'librechat-data-provider';
import type { TPushPrefs } from 'librechat-data-provider';
import type { TranslationKeys } from '~/hooks';
import {
  useGetStartupConfig,
  usePushPrefsQuery,
  useSetPushPrefsMutation,
  useSubscribePushMutation,
  useTestPushMutation,
  useUnsubscribePushMutation,
} from '~/data-provider';
import {
  currentSubscriptionEndpoint,
  disablePush,
  enablePush,
  notificationPermission,
  pushSupport,
} from '~/lib/push';
import { androidApp } from '~/lib/androidApp';
import { useLocalize, useRoleCan } from '~/hooks';

/**
 * Settings > Notifications: web push for this device and the kinds a person wants to hear about.
 *
 * Permission is only ever asked for from the enable button's own click — browsers deny a prompt
 * that no gesture opened, and the setting is per device, so "this device" is what the button
 * says. The kinds are per account, so they follow the person to every device.
 */

type DeviceState = 'checking' | 'off' | 'on' | 'denied';

const KINDS: Array<{
  key: keyof TPushPrefs;
  labelKey: TranslationKeys;
  descriptionKey: TranslationKeys;
}> = [
  {
    key: 'cards',
    labelKey: 'com_nav_push_kind_cards',
    descriptionKey: 'com_nav_push_kind_cards_description',
  },
  {
    key: 'mentions',
    labelKey: 'com_nav_push_kind_mentions',
    descriptionKey: 'com_nav_push_kind_mentions_description',
  },
  {
    key: 'sharedChat',
    labelKey: 'com_nav_push_kind_shared_chat',
    descriptionKey: 'com_nav_push_kind_shared_chat_description',
  },
];

export default function PushNotifications() {
  const localize = useLocalize();
  const { data: startupConfig } = useGetStartupConfig();
  const vapidPublicKey = startupConfig?.webPush?.vapidPublicKey ?? '';
  const support = useMemo(() => pushSupport(), []);
  const { data: prefs } = usePushPrefsQuery();
  const subscribeMutation = useSubscribePushMutation();
  const unsubscribeMutation = useUnsubscribePushMutation();
  const testMutation = useTestPushMutation();
  const prefsMutation = useSetPushPrefsMutation();
  /* letibot cards are the operator's; a child keeps mentions and shared chats. */
  const letibotSignals = useRoleCan(RoleCapability.letibotSignals);
  const kinds = letibotSignals ? KINDS : KINDS.filter(({ key }) => key !== 'cards');
  const [device, setDevice] = useState<DeviceState>('checking');
  const [endpoint, setEndpoint] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (support !== 'supported') {
      setDevice('off');
      return undefined;
    }
    if (notificationPermission() === 'denied') {
      setDevice('denied');
      return undefined;
    }
    let cancelled = false;
    currentSubscriptionEndpoint()
      .then((current) => {
        if (cancelled) {
          return;
        }
        setEndpoint(current);
        setDevice(current ? 'on' : 'off');
      })
      .catch(() => {
        if (!cancelled) {
          setDevice('off');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [support]);

  if (!vapidPublicKey) {
    return null;
  }
  if (support === 'ios_needs_install') {
    return (
      <div data-testid="push-ios-hint" className="text-text-secondary text-sm">
        {localize('com_nav_push_ios_hint')}
      </div>
    );
  }
  if (support !== 'supported') {
    return (
      <div data-testid="push-unavailable" className="text-text-secondary text-sm">
        {localize('com_nav_push_unavailable')}
      </div>
    );
  }

  const onEnable = async () => {
    setBusy(true);
    try {
      const subscription = await enablePush(vapidPublicKey);
      await subscribeMutation.mutateAsync(subscription);
      setEndpoint(subscription.endpoint);
      setDevice('on');
    } catch (error) {
      const code = (error as { code?: string } | null)?.code;
      setDevice(code === 'denied' ? 'denied' : 'off');
    } finally {
      setBusy(false);
    }
  };

  const onDisable = async () => {
    setBusy(true);
    try {
      await disablePush();
      if (endpoint) {
        unsubscribeMutation.mutate({ endpoint });
      }
      setEndpoint(null);
      setDevice('off');
    } finally {
      setBusy(false);
    }
  };

  const onToggleKind = (key: keyof TPushPrefs, value: boolean) => {
    prefsMutation.mutate({ [key]: value });
  };

  /** This device's row: on, blocked, or the one button that turns it on. */
  const renderDevice = () => {
    if (device === 'denied') {
      return (
        <div data-testid="push-denied" className="text-text-secondary text-xs">
          {/* The app has no address bar or site settings: the switch is in the phone's settings. */}
          {localize(androidApp() != null ? 'com_nav_push_denied_app' : 'com_nav_push_denied')}
        </div>
      );
    }
    if (device === 'on') {
      return (
        <div className="flex flex-wrap items-center gap-2">
          <span data-testid="push-enabled" className="text-text-primary text-sm">
            {localize('com_nav_push_enabled_here')}
          </span>
          <Button
            variant="outline"
            size="sm"
            data-testid="push-test"
            disabled={testMutation.isLoading || busy}
            onClick={() => testMutation.mutate()}
          >
            {localize('com_nav_push_send_test')}
          </Button>
          <Button
            variant="outline"
            size="sm"
            data-testid="push-disable"
            disabled={busy}
            onClick={onDisable}
          >
            {localize('com_nav_push_disable')}
          </Button>
        </div>
      );
    }
    return (
      <Button
        variant="default"
        size="sm"
        data-testid="push-enable"
        disabled={busy || device === 'checking'}
        onClick={onEnable}
      >
        {localize('com_nav_push_enable')}
      </Button>
    );
  };

  return (
    <div className="flex flex-col gap-3">
      <div>
        <div className="text-text-primary text-sm font-medium">
          {localize('com_nav_push_notifications')}
        </div>
        <div className="text-text-secondary mt-1 text-xs">
          {localize(
            letibotSignals
              ? 'com_nav_push_notifications_description'
              : 'com_nav_push_notifications_description_plain',
          )}
        </div>
      </div>

      {renderDevice()}

      {kinds.map(({ key, labelKey, descriptionKey }) => (
        <div key={key} className="flex items-center justify-between gap-4">
          <div>
            <div id={`push-kind-${key}-label`} className="text-text-primary text-sm">
              {localize(labelKey)}
            </div>
            <div className="text-text-secondary mt-1 text-xs">{localize(descriptionKey)}</div>
          </div>
          <Switch
            data-testid={`push-kind-${key}`}
            checked={prefs?.[key] ?? true}
            disabled={prefs == null || prefsMutation.isLoading}
            onCheckedChange={(value) => onToggleKind(key, value)}
            aria-labelledby={`push-kind-${key}-label`}
          />
        </div>
      ))}
    </div>
  );
}
