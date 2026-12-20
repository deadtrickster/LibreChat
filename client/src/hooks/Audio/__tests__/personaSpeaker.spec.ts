import { PersonaSpeaker } from '../personaSpeaker';
import type { SpeechPlayback } from '../personaSpeaker';
import { claimActiveSpeech, stopAllSpeech } from '../activeSpeech';

jest.mock('librechat-data-provider', () => ({
  dataService: { streamTextToSpeech: jest.fn() },
  getClientLimit: () => 60_000,
}));

type Call = { text: string; voice: string; signal: AbortSignal; finish: () => void };

/** A speech response whose single chunk arrives when the test calls `finish`. */
function setup() {
  const calls: Call[] = [];
  const playbacks: (SpeechPlayback & { chunks: number; ended: boolean; stopped: boolean })[] = [];
  const speaker = new PersonaSpeaker({
    fetchSpeech: (text, voice, signal) =>
      new Promise((resolve) => {
        let release: () => void = () => undefined;
        const gate = new Promise<void>((r) => (release = r));
        let sent = false;
        const body = {
          getReader: () => ({
            read: async () => {
              if (sent) {
                return { done: true, value: undefined };
              }
              await gate;
              sent = true;
              return { done: false, value: new Uint8Array([1, 2, 3]) };
            },
            releaseLock: () => undefined,
          }),
        };
        calls.push({ text, voice, signal, finish: release });
        resolve({ ok: true, status: 200, body } as unknown as Response);
      }),
    createPlayback: () => {
      const p = {
        chunks: 0,
        ended: false,
        stopped: false,
        onEnded: () => undefined,
        append() {
          p.chunks++;
        },
        pieceDone() {},
        end() {
          p.ended = true;
        },
        stop() {
          p.stopped = true;
        },
      };
      playbacks.push(p);
      return p;
    },
  });
  return { speaker, calls, playbacks };
}

const flush = () => new Promise((r) => setTimeout(r, 0));
const voices = { ru: 'ru-silero-xenia', en: 'en-emma', de: 'de-female' };
const base = { voices, fallbackVoice: 'en-heart' };

describe('PersonaSpeaker', () => {
  test('a whole message goes out in one request with the voice of its language', async () => {
    const { speaker, calls, playbacks } = setup();
    speaker.update({
      ...base,
      messageId: 'm1',
      text: 'Hallo! Ich bin Vega. Wie heißt du?',
      done: true,
    });
    await flush();
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      text: 'Hallo! Ich bin Vega. Wie heißt du?',
      voice: 'de-female',
    });
    calls[0].finish();
    await flush();
    expect(playbacks[0].chunks).toBe(1);
    expect(playbacks[0].ended).toBe(true);
  });

  test('a streamed message starts at its first whole sentence and sends the rest as it completes', async () => {
    const { speaker, calls, playbacks } = setup();
    speaker.update({ ...base, messageId: 'm2', text: 'Привет', done: false });
    await flush();
    expect(calls).toHaveLength(0);

    speaker.update({ ...base, messageId: 'm2', text: 'Привет! Меня зовут', done: false });
    await flush();
    expect(calls.map((c) => c.text)).toEqual(['Привет!']);
    expect(calls[0].voice).toBe('ru-silero-xenia');

    speaker.update({
      ...base,
      messageId: 'm2',
      text: 'Привет! Меня зовут Вега. Я живу',
      done: false,
    });
    await flush();
    // One request at a time: the second waits for the first to finish arriving.
    expect(calls).toHaveLength(1);
    calls[0].finish();
    await flush();
    expect(calls.map((c) => c.text)).toEqual(['Привет!', 'Меня зовут Вега.']);

    speaker.update({
      ...base,
      messageId: 'm2',
      text: 'Привет! Меня зовут Вега. Я живу здесь',
      done: true,
    });
    calls[1].finish();
    await flush();
    expect(calls.map((c) => c.text)).toEqual(['Привет!', 'Меня зовут Вега.', 'Я живу здесь']);
    calls[2].finish();
    await flush();
    expect(playbacks).toHaveLength(1);
    expect(playbacks[0].chunks).toBe(3);
    expect(playbacks[0].ended).toBe(true);
  });

  test('messages play one after another', async () => {
    const { speaker, calls, playbacks } = setup();
    speaker.update({ ...base, messageId: 'a', text: 'First reply.', done: true });
    speaker.update({ ...base, messageId: 'b', text: 'Second reply.', done: true });
    await flush();
    expect(calls.map((c) => c.text)).toEqual(['First reply.']);
    calls[0].finish();
    await flush();
    playbacks[0].onEnded();
    await flush();
    expect(calls.map((c) => c.text)).toEqual(['First reply.', 'Second reply.']);
  });

  test('stop silences the message, its queue, and the rest of its stream', async () => {
    const { speaker, calls, playbacks } = setup();
    speaker.update({ ...base, messageId: 'm3', text: 'One. Two', done: false });
    speaker.update({ ...base, messageId: 'm4', text: 'Queued.', done: true });
    await flush();
    expect(calls).toHaveLength(1);
    stopAllSpeech();
    expect(calls[0].signal.aborted).toBe(true);
    expect(playbacks[0].stopped).toBe(true);
    speaker.update({ ...base, messageId: 'm3', text: 'One. Two. Three.', done: true });
    await flush();
    expect(calls).toHaveLength(1);
    expect(speaker.speakingId).toBeNull();
  });

  test('a manual read-aloud elsewhere stops the persona voice', async () => {
    const { speaker, calls } = setup();
    speaker.update({ ...base, messageId: 'm5', text: 'Hello there.', done: true });
    await flush();
    claimActiveSpeech(Symbol('manual'), () => undefined);
    expect(calls[0].signal.aborted).toBe(true);
    expect(speaker.speakingId).toBeNull();
  });
});
