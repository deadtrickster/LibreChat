import type { TMessage } from 'librechat-data-provider';
import { upsertMessage } from '../useCollabEvents';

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
