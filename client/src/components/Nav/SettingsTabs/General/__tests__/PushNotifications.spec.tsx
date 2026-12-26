import React from 'react';
import userEvent from '@testing-library/user-event';
import { render, screen, waitFor } from '@testing-library/react';
import type { PushSupport } from '~/lib/push';

const mockPushSupport = jest.fn<PushSupport, []>();
const mockCurrentSubscriptionEndpoint = jest.fn<Promise<string | null>, []>();
const mockEnablePush = jest.fn();
const mockDisablePush = jest.fn();
const mockNotificationPermission = jest.fn<NotificationPermission | 'unsupported', []>();
const mockIsIosNeedsInstall = jest.fn<boolean, []>();

jest.mock('~/lib/push', () => ({
  __esModule: true,
  pushSupport: () => mockPushSupport(),
  currentSubscriptionEndpoint: () => mockCurrentSubscriptionEndpoint(),
  enablePush: (...args: unknown[]) => mockEnablePush(...args),
  disablePush: (...args: unknown[]) => mockDisablePush(...args),
  notificationPermission: () => mockNotificationPermission(),
  isIosNeedsInstall: () => mockIsIosNeedsInstall(),
}));

const mockStartupConfig = jest.fn();
const mockUsePushPrefsQuery = jest.fn();
const mockUseSetPushPrefsMutation = jest.fn();
const mockUseSubscribePushMutation = jest.fn();
const mockUseUnsubscribePushMutation = jest.fn();
const mockUseTestPushMutation = jest.fn();

jest.mock('~/data-provider', () => ({
  useGetStartupConfig: () => mockStartupConfig(),
  usePushPrefsQuery: () => mockUsePushPrefsQuery(),
  useSetPushPrefsMutation: () => mockUseSetPushPrefsMutation(),
  useSubscribePushMutation: () => mockUseSubscribePushMutation(),
  useUnsubscribePushMutation: () => mockUseUnsubscribePushMutation(),
  useTestPushMutation: () => mockUseTestPushMutation(),
}));

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
  useRoleCan: () => true,
}));

jest.mock('@librechat/client', () => ({
  ...jest.requireActual('@librechat/client'),
  useToastContext: () => ({ showToast: jest.fn() }),
}));

import PushNotifications from '../PushNotifications';

const VAPID =
  'BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U';

let mutatePrefs: jest.Mock;
let mutateSubscribe: jest.Mock;
let mutateUnsubscribe: jest.Mock;
let mutateTest: jest.Mock;

beforeEach(() => {
  mockPushSupport.mockReturnValue('supported');
  mockCurrentSubscriptionEndpoint.mockResolvedValue(null);
  mockEnablePush.mockResolvedValue({
    endpoint: 'https://push.example/one',
    keys: { p256dh: 'a', auth: 'b' },
  });
  mockDisablePush.mockResolvedValue(undefined);
  mockNotificationPermission.mockReturnValue('default');
  mockIsIosNeedsInstall.mockReturnValue(false);
  mockStartupConfig.mockReturnValue({
    data: { webPush: { enabled: true, vapidPublicKey: VAPID } },
  });
  mockUsePushPrefsQuery.mockReturnValue({
    data: { cards: true, mentions: true, sharedChat: false },
    isLoading: false,
  });
  mutatePrefs = jest.fn();
  mutateSubscribe = jest.fn();
  mutateUnsubscribe = jest.fn();
  mutateTest = jest.fn();
  mockUseSetPushPrefsMutation.mockReturnValue({ mutate: mutatePrefs, isLoading: false });
  mockUseSubscribePushMutation.mockReturnValue({ mutateAsync: mutateSubscribe, isLoading: false });
  mockUseUnsubscribePushMutation.mockReturnValue({ mutate: mutateUnsubscribe, isLoading: false });
  mockUseTestPushMutation.mockReturnValue({ mutate: mutateTest, isLoading: false });
});

describe('PushNotifications settings', () => {
  it('renders nothing when the server has no VAPID keys', async () => {
    mockStartupConfig.mockReturnValue({ data: { webPush: undefined } });
    mockPushSupport.mockReturnValue('unsupported');

    const { container } = render(<PushNotifications />);

    expect(container).toBeEmptyDOMElement();
  });

  it('asks for permission only when the enable button is clicked, then registers this device', async () => {
    const user = userEvent.setup();
    render(<PushNotifications />);

    expect(mockEnablePush).not.toHaveBeenCalled();
    expect(mockNotificationPermission()).toBe('default');

    await user.click(screen.getByTestId('push-enable'));

    await waitFor(() => expect(mockEnablePush).toHaveBeenCalledWith(VAPID));
    await waitFor(() => expect(mutateSubscribe).toHaveBeenCalled());
    expect(mutateSubscribe.mock.calls[0][0]).toEqual({
      endpoint: 'https://push.example/one',
      keys: { p256dh: 'a', auth: 'b' },
    });
    expect(await screen.findByTestId('push-enabled')).toBeInTheDocument();
  });

  it('says the device is blocked when the permission was denied', async () => {
    const user = userEvent.setup();
    mockEnablePush.mockRejectedValue({ code: 'denied' });
    render(<PushNotifications />);

    await user.click(screen.getByTestId('push-enable'));

    expect(await screen.findByTestId('push-denied')).toBeInTheDocument();
    expect(mutateSubscribe).not.toHaveBeenCalled();
  });

  it('shows this device as on when it already has a subscription', async () => {
    mockCurrentSubscriptionEndpoint.mockResolvedValue('https://push.example/one');
    mockNotificationPermission.mockReturnValue('granted');

    render(<PushNotifications />);

    expect(await screen.findByTestId('push-enabled')).toBeInTheDocument();
    expect(screen.getByTestId('push-test')).toBeInTheDocument();
  });

  it('turning notifications off on this device unsubscribes it', async () => {
    const user = userEvent.setup();
    mockCurrentSubscriptionEndpoint.mockResolvedValue('https://push.example/one');
    mockNotificationPermission.mockReturnValue('granted');
    render(<PushNotifications />);
    await screen.findByTestId('push-enabled');

    await user.click(screen.getByTestId('push-disable'));

    await waitFor(() => expect(mockDisablePush).toHaveBeenCalled());
    await waitFor(() =>
      expect(mutateUnsubscribe).toHaveBeenCalledWith({ endpoint: 'https://push.example/one' }),
    );
  });

  it('sends a test notification from the test button', async () => {
    const user = userEvent.setup();
    mockCurrentSubscriptionEndpoint.mockResolvedValue('https://push.example/one');
    mockNotificationPermission.mockReturnValue('granted');
    render(<PushNotifications />);
    await screen.findByTestId('push-enabled');

    await user.click(screen.getByTestId('push-test'));

    expect(mutateTest).toHaveBeenCalled();
  });

  it('shows each per-kind toggle with its stored value', async () => {
    mockCurrentSubscriptionEndpoint.mockResolvedValue('https://push.example/one');
    mockNotificationPermission.mockReturnValue('granted');
    render(<PushNotifications />);
    await screen.findByTestId('push-enabled');

    expect(screen.getByTestId('push-kind-cards')).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByTestId('push-kind-mentions')).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByTestId('push-kind-sharedChat')).toHaveAttribute('aria-checked', 'false');
  });

  it('writes a toggled kind back to the server', async () => {
    const user = userEvent.setup();
    mockCurrentSubscriptionEndpoint.mockResolvedValue('https://push.example/one');
    mockNotificationPermission.mockReturnValue('granted');
    render(<PushNotifications />);
    await screen.findByTestId('push-enabled');

    await user.click(screen.getByTestId('push-kind-cards'));

    await waitFor(() => expect(mutatePrefs).toHaveBeenCalledWith({ cards: false }));
  });

  it('explains that iPhone needs the app installed to the home screen', async () => {
    mockPushSupport.mockReturnValue('ios_needs_install');
    mockIsIosNeedsInstall.mockReturnValue(true);

    render(<PushNotifications />);

    expect(screen.getByTestId('push-ios-hint')).toHaveTextContent('com_nav_push_ios_hint');
    expect(screen.queryByTestId('push-enable')).toBeNull();
  });

  it('says the feature is unsupported in this browser instead of offering a button', () => {
    mockPushSupport.mockReturnValue('unsupported');

    render(<PushNotifications />);

    expect(screen.getByTestId('push-unavailable')).toBeInTheDocument();
    expect(screen.queryByTestId('push-enable')).toBeNull();
  });
});
