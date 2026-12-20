import type { TMessage } from 'librechat-data-provider';
import { upsertMessage, applyPersonaStream } from '../useCollabEvents';

const message = (messageId: string, text: string) =>
  ({ messageId, text, conversationId: 'c', isCreatedByUser: false }) as TMessage;

describe('upsertMessage', () => {
  it('appends a message another participant produced', () => {
    expect(
      upsertMessage([message('a', 'one')], message('b', 'two')).map((m) => m.messageId),
    ).toEqual(['a', 'b']);
  });

  it('replaces a streaming message in place as it grows', () => {
    const next = upsertMessage([message('a', 'one'), message('b', 'tw')], message('b', 'two'));
    expect(next.map((m) => m.text)).toEqual(['one', 'two']);
  });

  it('starts a list when nothing is cached', () => {
    expect(upsertMessage(undefined, message('a', 'one'))).toHaveLength(1);
  });
});

describe('applyPersonaStream', () => {
  const skeleton = {
    messageId: 'p1',
    conversationId: 'c',
    parentMessageId: 'h1',
    sender: 'Vega',
    iconURL: '/vega.png',
    text: '',
    isCreatedByUser: false,
    metadata: { personaId: 'vega' },
  } as TMessage;
  const delta = (index: number, text: string) => ({
    type: 'persona_delta',
    conversationId: 'c',
    personaId: 'vega',
    messageId: 'p1',
    index,
    delta: text,
    message: skeleton,
  });

  it('grows the persona message token by token under its name and avatar', () => {
    const streams = new Map();
    let messages: TMessage[] = [message('h1', 'Vega, hi')];
    messages = applyPersonaStream(streams, messages, delta(0, 'Hel'));
    messages = applyPersonaStream(streams, messages, delta(3, 'lo'));
    expect(messages[1]).toMatchObject({ messageId: 'p1', sender: 'Vega', text: 'Hello' });
    expect(messages[1].iconURL).toBe('/vega.png');
    expect(messages[1].unfinished).toBe(true);
    expect(messages[1].metadata).toEqual({ personaId: 'vega' });
    const saved = { ...messages[1], text: 'Hello!', unfinished: false };
    expect(upsertMessage(messages, saved)[1]).toMatchObject({ text: 'Hello!', unfinished: false });
  });

  it('a gap leaves the text for the saved message to fix', () => {
    const streams = new Map();
    let messages: TMessage[] = [];
    messages = applyPersonaStream(streams, messages, delta(0, 'Hel'));
    messages = applyPersonaStream(streams, messages, delta(9, 'xx'));
    expect(messages[0].text).toBe('Hel');
  });

  it('a stream dropped before it said anything leaves no message behind', () => {
    const streams = new Map();
    let messages: TMessage[] = applyPersonaStream(streams, [], delta(0, 'H'));
    messages = applyPersonaStream(streams, messages, {
      type: 'persona_stream_end',
      conversationId: 'c',
      messageId: 'p1',
      status: 'dropped',
    });
    expect(messages).toEqual([]);
    expect(streams.size).toBe(0);
  });
});
