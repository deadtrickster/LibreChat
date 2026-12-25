import { ContentTypes } from 'librechat-data-provider';
import type { TMessageContentParts } from 'librechat-data-provider';
import { contentPhase, formatElapsed, serverPhase } from '../waitLine';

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
});
