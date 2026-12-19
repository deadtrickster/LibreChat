import React from 'react';
import { dataService } from 'librechat-data-provider';
import { act, renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { getTTSCacheKey, getCachedTTSAudio, setCachedTTSAudio } from '~/utils';
import useTextToSpeechExternal from '../useTextToSpeechExternal';

let mockCache = false;
jest.mock('recoil', () => ({
  useRecoilValue: (key: string) => (key === 'cacheTTS' ? mockCache : false),
}));
beforeEach(() => {
  mockCache = false;
});
jest.mock('@librechat/client', () => ({ useToastContext: () => ({ showToast: jest.fn() }) }));
jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
  useAuthContext: () => ({ user: { id: 'user' } }),
}));
jest.mock('~/store', () => ({
  __esModule: true,
  default: {
    cacheTTS: 'cacheTTS',
    globalAudioFetchingFamily: jest.fn(),
    globalAudioPlayingFamily: jest.fn(),
  },
}));
jest.mock('~/utils', () => ({
  getTTSCacheGeneration: () => 0,
  getTTSCacheKey: jest.fn().mockResolvedValue('key'),
  getCachedTTSAudio: jest.fn(),
  setCachedTTSAudio: jest.fn(),
}));
jest.mock('~/data-provider', () => ({
  useVoicesQuery: () => ({ data: [] }),
}));
jest.mock('librechat-data-provider', () => ({
  MutationKeys: { textToSpeech: 'textToSpeech' },
  getClientLimit: () => 60000,
  dataService: { streamTextToSpeech: jest.fn() },
}));
class FakeSourceBuffer extends EventTarget {
  updating = false;
  appendBuffer = jest.fn((_data: ArrayBuffer) => {
    this.updating = true;
    queueMicrotask(() => {
      this.updating = false;
      this.dispatchEvent(new Event('updateend'));
    });
  });
}

function setup(supported = true) {
  const sourceBuffer = new FakeSourceBuffer();
  class FakeMediaSource extends EventTarget {
    static isTypeSupported = () => supported;
    readyState = 'open';
    addSourceBuffer = () => sourceBuffer;
    endOfStream = jest.fn();
  }
  const play = jest.fn().mockResolvedValue(undefined);
  const audio = {
    play,
    pause: jest.fn(),
    removeAttribute: jest.fn(),
    load: jest.fn(),
    src: 'blob:stream',
  };
  jest.spyOn(window, 'Audio').mockImplementation(() => audio as unknown as HTMLAudioElement);
  URL.createObjectURL = jest.fn((object: Blob | MediaSource) => {
    if (object instanceof FakeMediaSource) {
      queueMicrotask(() => object.dispatchEvent(new Event('sourceopen')));
      return 'blob:stream';
    }
    return 'blob:complete';
  });
  URL.revokeObjectURL = jest.fn();
  Object.defineProperty(window, 'MediaSource', {
    configurable: true,
    value: FakeMediaSource,
  });
  let finish: (value: ReadableStreamReadResult<Uint8Array>) => void;
  let signal: AbortSignal;
  jest.mocked(dataService.streamTextToSpeech).mockImplementation(async (_data, requestSignal) => {
    signal = requestSignal;
    const read = jest
      .fn()
      .mockResolvedValueOnce({ value: new Uint8Array([1]), done: false })
      .mockImplementation(
        () =>
          new Promise((resolve, reject) => {
            finish = resolve;
            signal.addEventListener(
              'abort',
              () => reject(new DOMException('Aborted', 'AbortError')),
              { once: true },
            );
          }),
      );
    return {
      ok: true,
      body: { getReader: () => ({ read, releaseLock: jest.fn() }) },
    } as unknown as Response;
  });
  const client = new QueryClient();
  const setIsSpeaking = jest.fn();
  const hook = renderHook(
    () =>
      useTextToSpeechExternal({
        setIsSpeaking,
        audioRef: { current: null },
        isLast: false,
      }),
    {
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    },
  );
  return {
    ...hook,
    audio,
    sourceBuffer,
    setIsSpeaking,
    end: () => finish({ done: true, value: undefined }),
    aborted: () => signal.aborted,
  };
}

it('starts manual playback before the speech response finishes', async () => {
  const { result, audio, sourceBuffer, end } = setup();
  await act(async () => {
    result.current.generateSpeechExternal('Long speech', false);
  });
  expect(audio.play).toHaveBeenCalled();
  expect(sourceBuffer.appendBuffer).toHaveBeenCalledWith(new Uint8Array([1]).buffer);
  await act(async () => {
    end();
  });
});

it('buffers unsupported media until completion', async () => {
  const { result, audio, end } = setup(false);
  await act(async () => {
    result.current.generateSpeechExternal('Long speech', false);
  });
  expect(audio.play).not.toHaveBeenCalled();
  await act(async () => {
    end();
  });
  expect(audio.play).toHaveBeenCalledTimes(1);
});

it('downloads only the complete response without playback', async () => {
  const click = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  const { result, audio, end } = setup();
  await act(async () => {
    result.current.generateSpeechExternal('Long speech', true);
  });
  expect(click).not.toHaveBeenCalled();
  await act(async () => {
    end();
  });
  expect(click).toHaveBeenCalledTimes(1);
  expect(audio.play).not.toHaveBeenCalled();
});

it('aborts and releases audio on cancellation', async () => {
  const { result, audio, aborted, setIsSpeaking } = setup();
  await act(async () => {
    result.current.generateSpeechExternal('Long speech', false);
  });
  await act(async () => {
    result.current.cancelSpeech();
  });
  expect(aborted()).toBe(true);
  expect(audio.pause).toHaveBeenCalled();
  expect(setIsSpeaking).toHaveBeenLastCalledWith(false);
});

it('aborts pending playback on unmount', async () => {
  const { result, audio, aborted, unmount } = setup();
  await act(async () => {
    result.current.generateSpeechExternal('Long speech', false);
  });
  await act(async () => {
    unmount();
  });
  expect(aborted()).toBe(true);
  expect(audio.pause).toHaveBeenCalled();
});

it('caches only completed audio and replays a cache hit without a request', async () => {
  mockCache = true;
  const { result, end } = setup();
  await act(async () => {
    result.current.generateSpeechExternal('Long speech', false);
  });
  expect(setCachedTTSAudio).not.toHaveBeenCalled();
  await act(async () => {
    end();
  });
  expect(setCachedTTSAudio).toHaveBeenCalledWith('key', expect.any(Blob), 0);
  jest.mocked(getCachedTTSAudio).mockReturnValueOnce(new Blob(['audio']));
  await act(async () => {
    result.current.generateSpeechExternal('Long speech', false);
  });
  expect(dataService.streamTextToSpeech).toHaveBeenCalledTimes(1);
});

it('does not request audio after cancellation during cache lookup', async () => {
  mockCache = true;
  let resolveKey: (key: string) => void;
  jest.mocked(getTTSCacheKey).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resolveKey = resolve;
      }),
  );
  const { result, audio } = setup();
  await act(async () => {
    result.current.generateSpeechExternal('Long speech', false);
  });
  await act(async () => {
    result.current.cancelSpeech();
    resolveKey('key');
  });
  expect(dataService.streamTextToSpeech).not.toHaveBeenCalled();
  expect(audio.play).not.toHaveBeenCalled();
});

it('aborts a replaced request before starting its successor', async () => {
  const { result, end } = setup();
  await act(async () => {
    result.current.generateSpeechExternal('First', false);
  });
  const oldSignal = jest.mocked(dataService.streamTextToSpeech).mock.calls[0][1];
  await act(async () => {
    result.current.generateSpeechExternal('Second', false);
  });
  expect(oldSignal.aborted).toBe(true);
  expect(dataService.streamTextToSpeech).toHaveBeenCalledTimes(2);
  await act(async () => {
    end();
  });
});

it('clears speaking state for empty text', async () => {
  const { result, setIsSpeaking, audio } = setup();
  await act(async () => {
    result.current.generateSpeechExternal('', false);
  });
  expect(dataService.streamTextToSpeech).not.toHaveBeenCalled();
  expect(audio.play).not.toHaveBeenCalled();
  expect(setIsSpeaking).toHaveBeenLastCalledWith(false);
  expect(result.current.isLoading).toBe(false);
});

it('releases audio and clears speaking state when a response carries no bytes', async () => {
  const { result, setIsSpeaking, audio } = setup();
  jest.mocked(dataService.streamTextToSpeech).mockResolvedValueOnce({
    ok: true,
    body: { getReader: () => ({ read: async () => ({ done: true }), releaseLock: jest.fn() }) },
  } as unknown as Response);
  await act(async () => {
    result.current.generateSpeechExternal('Long speech', false);
  });
  expect(audio.pause).toHaveBeenCalled();
  expect(setIsSpeaking).toHaveBeenLastCalledWith(false);
});

it('clears loading and speaking state after an unsuccessful response', async () => {
  const { result, setIsSpeaking, audio } = setup();
  jest.mocked(dataService.streamTextToSpeech).mockResolvedValueOnce({ ok: false } as Response);
  await act(async () => {
    result.current.generateSpeechExternal('Long speech', false);
  });
  expect(audio.play).not.toHaveBeenCalled();
  expect(setIsSpeaking).toHaveBeenLastCalledWith(false);
  expect(result.current.isLoading).toBe(false);
});

it('does not abort an active stream after the initial request deadline', async () => {
  jest.useFakeTimers({ doNotFake: ['queueMicrotask'] });
  try {
    const { result, aborted, end, unmount } = setup();
    await act(async () => {
      result.current.generateSpeechExternal('Long speech', false);
    });
    await act(async () => {
      jest.advanceTimersByTime(61000);
    });
    expect(aborted()).toBe(false);
    await act(async () => {
      end();
    });
    unmount();
  } finally {
    jest.useRealTimers();
  }
});

it('sends the whole text in one request, keeping abbreviations and list items whole', async () => {
  const { result, end } = setup();
  const text =
    'Для соуса возьмите кастрюлю и поставьте на слабый огонь, затем добавьте ' +
    'соль (1 ст. л. на 2 л), лавровый лист и перемешайте.\n\n' +
    '1. Вскипятите воду (2 л) и добавьте соль (1 ст. л. на 2 л).\n' +
    '2. Варите на слабом огне десять минут.';
  await act(async () => {
    result.current.generateSpeechExternal(text, false);
  });
  await act(async () => {
    end();
  });

  const requested = jest
    .mocked(dataService.streamTextToSpeech)
    .mock.calls.map(([data]) => (data as FormData).get('input'));
  expect(requested).toEqual([text]);
});

it('requests the repro sentence whole, without cutting at the abbreviation dot', async () => {
  const { result, end } = setup();
  const text = 'соль (1 ст. л. на 2 л), лавровый лист';
  await act(async () => {
    result.current.generateSpeechExternal(text, false);
  });
  await act(async () => {
    end();
  });

  const requested = jest
    .mocked(dataService.streamTextToSpeech)
    .mock.calls.map(([data]) => (data as FormData).get('input'));
  expect(requested).toEqual([text]);
});

it('appends each chunk as it arrives while the response is still open', async () => {
  const { result, sourceBuffer, audio } = setup();
  let resolveRead: ((result: ReadableStreamReadResult<Uint8Array>) => void) | undefined;
  const read = jest.fn(
    () =>
      new Promise<ReadableStreamReadResult<Uint8Array>>((resolve) => {
        resolveRead = resolve;
      }),
  );
  jest.mocked(dataService.streamTextToSpeech).mockResolvedValueOnce({
    ok: true,
    body: { getReader: () => ({ read, releaseLock: jest.fn() }) },
  } as unknown as Response);
  const appended = () =>
    sourceBuffer.appendBuffer.mock.calls.map(
      ([buffer]) => new Uint8Array(buffer as ArrayBuffer)[0],
    );

  await act(async () => {
    result.current.generateSpeechExternal('соль (1 ст. л. на 2 л), лавровый лист', false);
  });
  await act(async () => {
    resolveRead?.({ done: false, value: new Uint8Array([1]) });
  });
  expect(audio.play).toHaveBeenCalledTimes(1);
  expect(appended()).toEqual([1]);

  await act(async () => {
    resolveRead?.({ done: false, value: new Uint8Array([2]) });
  });
  expect(appended()).toEqual([1, 2]);

  await act(async () => {
    resolveRead?.({ done: true, value: undefined });
  });
  expect(appended()).toEqual([1, 2]);
});

it('caches the whole text under one key', async () => {
  mockCache = true;
  const { result, end } = setup();
  const text = 'соль (1 ст. л. на 2 л), лавровый лист';
  await act(async () => {
    result.current.generateSpeechExternal(text, false);
  });
  await act(async () => {
    end();
  });
  expect(jest.mocked(getTTSCacheKey).mock.calls[0][0]).toBe(text);
  expect(setCachedTTSAudio).toHaveBeenCalledWith('key', expect.any(Blob), 0);
});

it('pauses, resumes and stops manual playback', async () => {
  const { result, audio, aborted, setIsSpeaking } = setup();
  await act(async () => {
    result.current.generateSpeechExternal('Long speech', false);
  });
  expect(audio.play).toHaveBeenCalledTimes(1);

  await act(async () => {
    result.current.pauseSpeech();
  });
  expect(audio.pause).toHaveBeenCalledTimes(1);
  expect(result.current.isPaused).toBe(true);

  await act(async () => {
    result.current.resumeSpeech();
  });
  expect(result.current.isPaused).toBe(false);
  expect(audio.play).toHaveBeenCalledTimes(2);

  await act(async () => {
    result.current.cancelSpeech();
  });
  expect(aborted()).toBe(true);
  expect(result.current.isPaused).toBe(false);
  expect(setIsSpeaking).toHaveBeenLastCalledWith(false);
});

it('stops the message already playing when another message starts', async () => {
  const first = setup();
  await act(async () => {
    first.result.current.generateSpeechExternal('First speech', false);
  });
  expect(first.audio.play).toHaveBeenCalled();

  const second = setup();
  await act(async () => {
    second.result.current.generateSpeechExternal('Second speech', false);
  });

  expect(first.audio.pause).toHaveBeenCalled();
  expect(first.setIsSpeaking).toHaveBeenLastCalledWith(false);
  expect(second.audio.play).toHaveBeenCalled();
});
