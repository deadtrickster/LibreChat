import { ContentTypes } from 'librechat-data-provider';
import type { TMessageContentParts } from 'librechat-data-provider';
import {
  contentPhase,
  contentSignature,
  formatElapsed,
  phaseSince,
  prefillLeftS,
  serverPhase,
} from '../waitLine';

const text = (value: string) => ({ type: ContentTypes.TEXT, text: value }) as TMessageContentParts;

describe('wait line phases', () => {
  it('reads a reply with nothing in it as waiting for the model', () => {
    expect(contentPhase(undefined)).toEqual({ kind: 'model' });
    expect(contentPhase([text('')])).toEqual({ kind: 'model' });
  });

  it('names thinking, a running tool and a quiet reply', () => {
    expect(
      contentPhase([{ type: ContentTypes.THINK, think: 'hm' } as TMessageContentParts]),
    ).toEqual({
      kind: 'thinking',
    });
    const running = {
      type: ContentTypes.TOOL_CALL,
      tool_call: { id: 'c1', name: 'bash', args: '{}', type: 'tool_call' },
    } as unknown as TMessageContentParts;
    expect(contentPhase([text('Let me look.'), running])).toEqual({ kind: 'tool', name: 'bash' });
    expect(contentPhase([text('Half a sentence')])).toEqual({ kind: 'working' });
  });

  it('says nothing under a card that waits on the person', () => {
    const card = {
      type: 'card',
      card: { id: 'k', choices: [] },
    } as unknown as TMessageContentParts;
    expect(contentPhase([text('A question.'), card])).toEqual({ kind: 'card' });
  });

  it('words what head-api reports, prefill with its share and time left', () => {
    expect(serverPhase(null)).toBeNull();
    expect(
      serverPhase({ phase: 'queued', since_ms: 1, ahead: 2, prefill: null, tool: null }),
    ).toEqual({ kind: 'queued', ahead: 2 });
    expect(
      serverPhase({
        phase: 'prefill',
        since_ms: 1,
        ahead: null,
        tool: null,
        prefill: { total: 32_000, cache: 0, processed: 8_000, time_ms: 4_000, estimated: true },
      }),
    ).toEqual({ kind: 'prefill', percent: 25, leftS: 12, estimated: true });
    expect(
      serverPhase({
        phase: 'tool',
        since_ms: 1,
        ahead: null,
        prefill: null,
        tool: { name: 'bash', label: 'Bash' },
      }),
    ).toEqual({ kind: 'tool', name: 'Bash' });
  });

  it('formats elapsed time', () => {
    expect(formatElapsed(900)).toBe('0 s');
    expect(formatElapsed(12_400)).toBe('12 s');
    expect(formatElapsed(65_000)).toBe('1 min 05 s');
  });

  it('predicts no time left until a rate is measured, and drops absurd predictions', () => {
    const prefill = { total: 32_000, cache: 0, processed: 0, time_ms: 0, estimated: true };
    expect(prefillLeftS(prefill)).toBeNull();
    expect(prefillLeftS({ ...prefill, processed: 100, time_ms: 200 })).toBeNull();
    expect(prefillLeftS({ ...prefill, cache: 4_000, processed: 4_000, time_ms: 5_000 })).toBeNull();
    expect(prefillLeftS({ ...prefill, processed: 8_000, time_ms: 4_000 })).toBe(12);
    expect(
      prefillLeftS({ ...prefill, total: 1_000_000, processed: 10, time_ms: 10_000 }),
    ).toBeNull();
    expect(
      serverPhase({
        phase: 'prefill',
        since_ms: 1,
        ahead: null,
        tool: null,
        prefill,
      }),
    ).toEqual({ kind: 'prefill', percent: 0, leftS: null, estimated: true });
  });

  it('keeps a phase clock only for a phase that began inside this turn', () => {
    const now = 1_000_000;
    expect(phaseSince(now - 375 * 60_000, now - 49_000, now)).toBeNull();
    expect(phaseSince(now - 48_500, now - 49_000, now)).toBeNull();
    expect(phaseSince(now - 10_000, now - 49_000, now)).toBe(now - 10_000);
    expect(phaseSince(now + 5_000, now - 49_000, now)).toBeNull();
    expect(phaseSince(now - 10_000, null, now)).toBeNull();
    expect(phaseSince(null, now - 49_000, now)).toBeNull();
  });

  it('signs the reply by what changes on screen', () => {
    const running = {
      type: ContentTypes.TOOL_CALL,
      tool_call: { id: 'c1', name: 'bash', args: '{}', type: 'tool_call' },
    } as unknown as TMessageContentParts;
    const ended = {
      type: ContentTypes.TOOL_CALL,
      tool_call: { id: 'c1', name: 'bash', args: '{}', type: 'tool_call', output: 'ok' },
    } as unknown as TMessageContentParts;
    const base = contentSignature([text('Hi')]);
    expect(contentSignature([text('Hi')])).toBe(base);
    expect(contentSignature([text('Hi!')])).not.toBe(base);
    expect(contentSignature([text('Hi'), running])).not.toBe(contentSignature([text('Hi'), ended]));
  });

  it('formats time left the way it formats elapsed time', () => {
    expect(formatElapsed(125_000)).toBe('2 min 05 s');
  });
});
