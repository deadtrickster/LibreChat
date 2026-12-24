import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { RecoilRoot } from 'recoil';
import '@testing-library/jest-dom';
import type { AssistantMe, ContextInfo, TalkEvent } from '~/data-provider/Assistant';

const mockService = {
  getAssistantMe: jest.fn(),
  getAssistantContext: jest.fn(),
  getReminders: jest.fn(),
  saveAssistantSettings: jest.fn(),
  talkStream: jest.fn(),
};
jest.mock('~/data-provider/Assistant/service', () => ({
  ...jest.requireActual('~/data-provider/Assistant/service'),
  getAssistantMe: () => mockService.getAssistantMe(),
  getAssistantContext: () => mockService.getAssistantContext(),
  getReminders: () => mockService.getReminders(),
  saveAssistantSettings: (b: unknown) => mockService.saveAssistantSettings(b),
  talkStream: (...args: unknown[]) => mockService.talkStream(...args),
}));
jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string, args?: Record<string, string>) =>
    args ? `${key}:${Object.values(args).join(',')}` : key,
}));
jest.mock('~/hooks/AuthContext', () => ({
  useAuthContext: () => ({ token: 'tok', isAuthenticated: true }),
}));
const mockRefresh = jest.fn();
jest.mock('librechat-data-provider', () => {
  const actual = jest.requireActual('librechat-data-provider');
  return {
    ...actual,
    request: {
      ...actual.request,
      refreshToken: () => mockRefresh(),
      dispatchTokenUpdatedEvent: () => undefined,
    },
  };
});
jest.mock('~/routes/useAuthRedirect', () => () => ({ isAuthenticated: true }));
jest.mock('~/store', () => ({
  __esModule: true,
  default: { lang: jest.requireActual('recoil').atom({ key: 'lang-test', default: 'en-US' }) },
}));

import VoiceSheet from '../VoiceSheet';
import { MAX_SECONDS, SILENCE_SECONDS } from '../useVoiceRecorder';

const me: AssistantMe = {
  enabled: true,
  profile: {
    name: 'Robo',
    conversationId: 'assist-1',
    personaId: null,
    tz: 'Europe/Berlin',
    namedBy: null,
    newAfterMin: 10,
  },
  family: { role: 'adult', userId: 'u', guardians: [], kids: [] },
  canRename: true,
};

const continuing: ContextInfo = {
  current: { id: 't1', label: 'owls', lastAt: '2026-12-24T10:00:00Z' },
  newAfterMin: 10,
  defaultMode: 'continue',
};

const wrap = (path = '/voice') =>
  render(
    <RecoilRoot>
      <QueryClientProvider
        client={
          new QueryClient({
            defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
            logger: { log: () => {}, warn: () => {}, error: () => {} },
          })
        }
      >
        <MemoryRouter initialEntries={[path]}>
          <VoiceSheet />
        </MemoryRouter>
      </QueryClientProvider>
    </RecoilRoot>,
  );

/* A microphone whose level the test sets: 0 is silence. */
let level = 0.2;
const recorders: Array<{ state: string; pause: jest.Mock; resume: jest.Mock; stop: jest.Mock }> =
  [];
beforeAll(() => {
  class FakeRecorder {
    state = 'inactive';
    mimeType = 'audio/webm';
    ondataavailable: ((e: { data: Blob }) => void) | null = null;
    onstop: (() => void) | null = null;
    pause = jest.fn(() => {
      this.state = 'paused';
    });

    resume = jest.fn(() => {
      this.state = 'recording';
    });

    stop = jest.fn(() => {
      this.state = 'inactive';
      this.ondataavailable?.({ data: new Blob(['x'], { type: 'audio/webm' }) });
      this.onstop?.();
    });

    start() {
      this.state = 'recording';
    }

    static isTypeSupported = () => true;
    constructor() {
      recorders.push(this);
    }
  }
  class FakeAudioContext {
    createAnalyser() {
      return {
        fftSize: 4,
        getFloatTimeDomainData: (buf: Float32Array) => buf.fill(level),
      };
    }

    createMediaStreamSource() {
      return { connect: () => undefined };
    }

    close() {
      return Promise.resolve();
    }
  }
  Object.assign(window, { MediaRecorder: FakeRecorder, AudioContext: FakeAudioContext });
  Object.defineProperty(navigator, 'mediaDevices', {
    value: { getUserMedia: async () => ({ getTracks: () => [{ stop: () => undefined }] }) },
    configurable: true,
  });
});

beforeEach(() => {
  jest.clearAllMocks();
  recorders.length = 0;
  level = 0.2;
  mockService.getAssistantMe.mockResolvedValue(me);
  mockService.getAssistantContext.mockResolvedValue(continuing);
  mockService.getReminders.mockResolvedValue({ reminders: [], setForOthers: [] });
  mockService.talkStream.mockImplementation(
    async (_f: unknown, _a: unknown, _t: unknown, onEvent: (e: TalkEvent) => void) => {
      onEvent({
        type: 'context',
        data: {
          id: 't1',
          label: 'owls',
          mode: 'continue',
          by: 'default',
          next: { id: 't1', label: 'owls' },
        },
      });
      onEvent({ type: 'delta', data: { text: 'About 20 years.' } });
    },
  );
});

describe('VoiceSheet context', () => {
  it('shows where the next turn goes and sends the shown choice with the topic id', async () => {
    wrap();
    expect(await screen.findByText('com_assistant_ctx_continuing:owls')).toBeInTheDocument();
    fireEvent.change(screen.getByTestId('voice-text'), {
      target: { value: 'how long do they live' },
    });
    fireEvent.submit(screen.getByTestId('voice-text').closest('form') as HTMLFormElement);
    expect(await screen.findByText('About 20 years.')).toBeInTheDocument();
    expect(mockService.talkStream.mock.calls[0][0]).toMatchObject({
      text: 'how long do they live',
      context: 'continue',
      contextId: 't1',
      contextBy: 'default',
    });
  });

  it('switches to a new topic in one tap, and says the tap chose it', async () => {
    wrap();
    fireEvent.click(await screen.findByTestId('voice-context-toggle'));
    expect(screen.getByTestId('voice-context-label')).toHaveAttribute('data-mode', 'new');
    fireEvent.change(screen.getByTestId('voice-text'), { target: { value: 'what is a carp' } });
    fireEvent.submit(screen.getByTestId('voice-text').closest('form') as HTMLFormElement);
    await waitFor(() => expect(mockService.talkStream).toHaveBeenCalled());
    expect(mockService.talkStream.mock.calls[0][0]).toMatchObject({
      context: 'new',
      contextBy: 'tap',
      contextId: undefined,
    });
  });

  it('refreshes a run-out token once and resends the turn', async () => {
    const ok = mockService.talkStream.getMockImplementation();
    mockService.talkStream
      .mockImplementationOnce(async () => {
        throw Object.assign(new Error('talk failed: 401'), { status: 401 });
      })
      .mockImplementationOnce(ok as never);
    mockRefresh.mockResolvedValue({ token: 'fresh' });
    wrap();
    await screen.findByText('com_assistant_ctx_continuing:owls');
    fireEvent.change(screen.getByTestId('voice-text'), { target: { value: 'hello' } });
    fireEvent.submit(screen.getByTestId('voice-text').closest('form') as HTMLFormElement);
    expect(await screen.findByText('About 20 years.')).toBeInTheDocument();
    expect(mockService.talkStream.mock.calls.map((c) => c[2])).toEqual(['tok', 'fresh']);
  });

  it('shows N and saves a new one', async () => {
    mockService.saveAssistantSettings.mockResolvedValue({ newAfterMin: 30 });
    wrap();
    const select = await screen.findByTestId('voice-new-after');
    expect(select).toHaveValue('10');
    fireEvent.change(select, { target: { value: '30' } });
    await waitFor(() =>
      expect(mockService.saveAssistantSettings).toHaveBeenCalledWith({ newAfterMin: 30 }),
    );
  });
});

describe('VoiceSheet turn end', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  const startByTap = async () => {
    const mic = await screen.findByTestId('voice-mic');
    await act(async () => {
      fireEvent.pointerDown(mic);
      fireEvent.pointerUp(mic);
    });
    await waitFor(() => expect(recorders).toHaveLength(1));
    return mic;
  };

  it('never sends on a pause: silence only stops listening and says so', async () => {
    wrap();
    await startByTap();
    level = 0;
    await act(async () => {
      jest.advanceTimersByTime((SILENCE_SECONDS + 1) * 1000);
    });
    const status = screen.getByTestId('voice-status');
    expect(status).toHaveAttribute('data-state', 'paused');
    expect(status).toHaveAttribute('data-reason', 'silence');
    expect(status).toHaveTextContent('com_assistant_voice_stopped_silence');
    expect(recorders[0].pause).toHaveBeenCalled();
    expect(mockService.talkStream).not.toHaveBeenCalled();
  });

  it('stops listening at the length limit and does not record past it', async () => {
    wrap();
    const mic = await startByTap();
    await act(async () => {
      jest.advanceTimersByTime((MAX_SECONDS + 1) * 1000);
    });
    expect(screen.getByTestId('voice-status')).toHaveAttribute('data-reason', 'max');
    expect(mockService.talkStream).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.pointerDown(mic);
      fireEvent.pointerUp(mic);
    });
    expect(recorders[0].resume).not.toHaveBeenCalled();
  });

  it('sends on the second tap, with the audio', async () => {
    wrap();
    const mic = await startByTap();
    await act(async () => {
      jest.advanceTimersByTime(3000);
      fireEvent.pointerDown(mic);
      fireEvent.pointerUp(mic);
    });
    await waitFor(() => expect(mockService.talkStream).toHaveBeenCalled());
    const [fields, audio] = mockService.talkStream.mock.calls[0];
    expect(audio).toBeInstanceOf(Blob);
    expect(fields).toMatchObject({ via: 'talk', speak: true });
  });

  it('sends when a hold is released', async () => {
    wrap();
    const mic = await screen.findByTestId('voice-mic');
    await act(async () => {
      fireEvent.pointerDown(mic);
    });
    await waitFor(() => expect(recorders).toHaveLength(1));
    await act(async () => {
      jest.advanceTimersByTime(1500);
      fireEvent.pointerUp(mic);
    });
    await waitFor(() => expect(mockService.talkStream).toHaveBeenCalled());
  });

  it('discards the recording on stop', async () => {
    wrap();
    await startByTap();
    await act(async () => {
      fireEvent.click(screen.getByTestId('voice-stop'));
    });
    expect(screen.getByTestId('voice-status')).toHaveAttribute('data-state', 'idle');
    expect(mockService.talkStream).not.toHaveBeenCalled();
  });
});

describe('VoiceSheet locked', () => {
  it('says what works while locked and offers unlock when the server asks', async () => {
    mockService.talkStream.mockImplementation(
      async (_f: unknown, _a: unknown, _t: unknown, onEvent: (e: TalkEvent) => void) => {
        onEvent({ type: 'delta', data: { text: 'Unlock the phone to ask that.' } });
        onEvent({ type: 'action', data: { type: 'unlock' } });
      },
    );
    const posted: string[] = [];
    (window as unknown as { letichatNative?: unknown }).letichatNative = {
      postMessage: (m: string) => posted.push(m),
    };
    wrap('/voice?locked=1');
    expect(await screen.findByTestId('voice-locked')).toBeInTheDocument();
    expect(screen.queryByTestId('voice-next')).toBeNull();
    fireEvent.change(screen.getByTestId('voice-text'), { target: { value: 'what do you know' } });
    fireEvent.submit(screen.getByTestId('voice-text').closest('form') as HTMLFormElement);
    fireEvent.click(await screen.findByTestId('voice-unlock'));
    expect(mockService.talkStream.mock.calls[0][0]).toMatchObject({ locked: true });
    expect(posted.map((m) => JSON.parse(m))).toContainEqual({
      op: 'voice.open',
      args: { path: '/c/assist-1' },
    });
    act(() => {
      window.dispatchEvent(new CustomEvent('letichat:voice', { detail: { locked: false } }));
    });
    expect(screen.queryByTestId('voice-locked')).toBeNull();
    delete (window as unknown as { letichatNative?: unknown }).letichatNative;
  });
});
