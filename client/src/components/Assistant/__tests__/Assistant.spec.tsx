import React from 'react';
import userEvent from '@testing-library/user-event';
import { render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import '@testing-library/jest-dom';
import type { AssistantMe, Reminder } from '~/data-provider/Assistant';
import { chipsOf, countdown } from '../reminderFormat';

const mockService = {
  getAssistantMe: jest.fn(),
  getReminders: jest.fn(),
  snoozeReminder: jest.fn(),
  finishReminder: jest.fn(),
  cancelReminder: jest.fn(),
  createReminder: jest.fn(),
  saveKidSettings: jest.fn(),
};
jest.mock('~/data-provider/Assistant/service', () => ({
  ...jest.requireActual('~/data-provider/Assistant/service'),
  getAssistantMe: () => mockService.getAssistantMe(),
  getReminders: (owner?: string) => mockService.getReminders(owner),
  snoozeReminder: (id: string) => mockService.snoozeReminder(id),
  finishReminder: (id: string) => mockService.finishReminder(id),
  cancelReminder: (id: string, all: boolean) => mockService.cancelReminder(id, all),
  createReminder: (body: unknown) => mockService.createReminder(body),
  saveKidSettings: (kidId: string, body: unknown) => mockService.saveKidSettings(kidId, body),
}));
jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string, args?: Record<string, string>) =>
    args ? `${key}:${Object.values(args).join(',')}` : key,
}));
jest.mock('~/hooks/AuthContext', () => ({
  AuthContext: jest.requireActual('react').createContext({ isAuthenticated: true }),
}));

import AssistantDock from '../AssistantDock';
import AssistantMessageExtras from '../AssistantMessageExtras';
import FamilySettings from '../FamilySettings';

const reminder = (over: Partial<Reminder>): Reminder => ({
  id: 'r1',
  owner: 'kid',
  createdBy: 'kid',
  text: 'Tea',
  kind: 'reminder',
  recurring: false,
  nextFireAt: '2026-12-24T18:10:00.000Z',
  state: 'scheduled',
  occurrence: 0,
  snoozes: 0,
  snoozeUntil: null,
  policy: { ownerMayCancel: true, ownerMaySnooze: true, maxSnoozes: null },
  history: [],
  words: 'today 19:10',
  ...over,
});

const me = (role: 'kid' | 'adult', over: Partial<AssistantMe['family']> = {}): AssistantMe => ({
  enabled: true,
  profile: {
    name: 'Robo',
    conversationId: 'assist-1',
    personaId: null,
    tz: 'Europe/Berlin',
    namedBy: null,
  },
  family: { role, userId: 'u', guardians: [], kids: [], ...over },
  canRename: role !== 'kid',
});

const wrap = (ui: React.ReactElement) =>
  render(
    <QueryClientProvider
      client={
        new QueryClient({
          defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
          logger: { log: () => {}, warn: () => {}, error: () => {} },
        })
      }
    >
      {ui}
    </QueryClientProvider>,
  );

beforeEach(() => {
  Object.values(mockService).forEach((fn) => fn.mockReset());
});

describe('reminder chips', () => {
  it('sorts what rings, timers and the next reminder apart, a snooze by its end', () => {
    const chips = chipsOf([
      reminder({ id: 'a', kind: 'timer', nextFireAt: '2026-12-24T18:20:00Z' }),
      reminder({
        id: 'b',
        kind: 'timer',
        state: 'snoozed',
        nextFireAt: '2026-12-24T18:00:00Z',
        snoozeUntil: '2026-12-24T18:30:00Z',
      }),
      reminder({ id: 'c', state: 'delivered' }),
      reminder({ id: 'd', nextFireAt: '2026-12-25T08:00:00Z' }),
      reminder({ id: 'e', state: 'missed' }),
    ]);
    expect(chips.ringing.map((r) => r.id)).toEqual(['c']);
    expect(chips.timers.map((r) => r.id)).toEqual(['a', 'b']);
    expect(chips.next?.id).toBe('d');
    expect(chips.missed.map((r) => r.id)).toEqual(['e']);
    expect(countdown('2026-12-24T18:20:00Z', Date.parse('2026-12-24T18:15:55Z'))).toBe('4:05');
  });
});

describe('AssistantDock', () => {
  it('shows only in the Assistant chat, with the kid notice and a ringing reminder to snooze', async () => {
    mockService.getAssistantMe.mockResolvedValue(me('kid', { supervised: true }));
    mockService.getReminders.mockResolvedValue({
      reminders: [reminder({ state: 'delivered' })],
      setForOthers: [],
    });
    mockService.snoozeReminder.mockResolvedValue(reminder({ state: 'snoozed' }));
    const other = wrap(<AssistantDock conversationId="other" />);
    await waitFor(() => expect(mockService.getAssistantMe).toHaveBeenCalled());
    expect(screen.queryByTestId('assistant-dock')).toBeNull();
    other.unmount();
    wrap(<AssistantDock conversationId="assist-1" />);
    expect(await screen.findByTestId('assistant-kid-notice')).toHaveTextContent(
      'com_assistant_kid_notice',
    );
    const ringing = await screen.findByTestId('assistant-chip-ringing');
    await userEvent.click(screen.getByText('com_assistant_snooze', { selector: 'button' }));
    expect(ringing).toHaveTextContent('Tea');
    await waitFor(() => expect(mockService.snoozeReminder).toHaveBeenCalledWith('r1'));
  });
});

describe('AssistantMessageExtras', () => {
  it('renders a rung reminder with Snooze and Done, and says what happened', async () => {
    mockService.finishReminder.mockResolvedValue(reminder({ state: 'done' }));
    wrap(
      <AssistantMessageExtras
        message={
          {
            messageId: 'm',
            isCreatedByUser: false,
            text: 'Tea',
            metadata: {
              assistant: {
                via: 'reminder',
                reminder: { id: 'r1', occurrence: 0, kind: 'reminder', text: 'Tea', from: 'Alex' },
              },
            },
          } as never
        }
      />,
    );
    expect(screen.getByTestId('assistant-reminder-card')).toHaveTextContent(
      'com_assistant_from:Alex',
    );
    await userEvent.click(screen.getByTestId('assistant-reminder-done'));
    expect(await screen.findByTestId('assistant-reminder-result')).toHaveTextContent(
      'com_assistant_finished',
    );
  });

  it('marks how a request arrived and shows queued work', () => {
    wrap(
      <>
        <AssistantMessageExtras
          message={
            {
              messageId: 'a',
              isCreatedByUser: true,
              text: 'x',
              metadata: { assistant: { via: 'talk' } },
            } as never
          }
        />
        <AssistantMessageExtras
          message={
            {
              messageId: 'b',
              isCreatedByUser: false,
              text: 'y',
              metadata: {
                assistant: { handoff: { id: 'h', title: 'Compare tools', state: 'queued' } },
              },
            } as never
          }
        />
      </>,
    );
    expect(screen.getByTestId('assistant-via')).toHaveTextContent('com_assistant_via_talk');
    expect(screen.getByTestId('assistant-work-card')).toHaveTextContent('Compare tools');
  });

  it('says which topic a spoken turn went into', () => {
    const turn = (id: string, context: Record<string, unknown>) => (
      <AssistantMessageExtras
        key={id}
        message={
          {
            messageId: id,
            isCreatedByUser: true,
            text: 'x',
            metadata: { assistant: { via: 'talk', context } },
          } as never
        }
      />
    );
    wrap(
      <>
        {turn('a', { id: 't', label: 'owls', mode: 'new' })}
        {turn('b', { id: 't', label: 'owls', mode: 'continue' })}
        {turn('c', { id: 'r', label: 'timer 5 min', mode: 'new', singleShot: true })}
      </>,
    );
    expect(screen.getAllByTestId('assistant-context').map((e) => e.textContent)).toEqual([
      'com_assistant_ctx_new_label:owls',
      'com_assistant_ctx_continuing:owls',
      'com_assistant_ctx_one_off',
    ]);
  });

  it('confirms a reminder for a kid only on its card', async () => {
    mockService.createReminder.mockResolvedValue(reminder({}));
    wrap(
      <AssistantMessageExtras
        message={
          {
            messageId: 'c',
            isCreatedByUser: false,
            text: 'z',
            metadata: {
              assistant: {
                cards: [
                  {
                    type: 'reminder_for_other',
                    forUserId: 'kid',
                    forName: 'Kid',
                    proposal: { text: 'piano', in_minutes: 30 },
                  },
                ],
              },
            },
          } as never
        }
      />,
    );
    expect(mockService.createReminder).not.toHaveBeenCalled();
    await userEvent.click(screen.getByTestId('assistant-card-confirm'));
    await waitFor(() =>
      expect(mockService.createReminder).toHaveBeenCalledWith({
        text: 'piano',
        forUserId: 'kid',
        inMinutes: 30,
      }),
    );
  });
});

describe('FamilySettings', () => {
  it('shows a kid their level read-only', async () => {
    mockService.getAssistantMe.mockResolvedValue(
      me('kid', {
        supervised: true,
        safety: {
          level: 'strict',
          safeSearch: 'strict',
          fetchFilter: 'allowlist',
          imageSearch: false,
          notify: 'every_search',
          tools: [],
          setBy: 'p',
        },
      }),
    );
    wrap(<FamilySettings />);
    expect(await screen.findByTestId('assistant-kid-level')).toHaveTextContent(
      'com_assistant_level_strict',
    );
    expect(screen.queryByRole('radiogroup')).toBeNull();
    expect(screen.queryByTestId('assistant-name-input')).toBeNull();
  });

  it('lets a guardian pick a kid level', async () => {
    const kid = {
      userId: 'kid',
      name: 'Kid',
      assistantName: 'Robo',
      ageBand: 'child8',
      safety: { level: 'standard' as const, overrides: {} },
      effective: {
        level: 'standard' as const,
        safeSearch: 'strict' as const,
        fetchFilter: 'check' as const,
        imageSearch: true,
        notify: 'none' as const,
        tools: [],
      },
      allowedHours: null,
      dailyBudget: null,
    };
    mockService.getAssistantMe.mockResolvedValue(me('adult', { kids: [kid] }));
    mockService.saveKidSettings.mockResolvedValue(kid);
    wrap(<FamilySettings />);
    await screen.findByTestId('assistant-kid-kid');
    expect(screen.queryByTestId('assistant-ovr-safeSearch-kid')).toBeNull();
    expect(screen.getByTestId('assistant-ovr-fetchFilter-kid')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('radio', { name: 'com_assistant_level_strict' }));
    await waitFor(() =>
      expect(mockService.saveKidSettings).toHaveBeenCalledWith('kid', { level: 'strict' }),
    );
  });
});
