import type { TMessage } from 'librechat-data-provider';
import { collabSystemLine } from '../wakeup';

const message = (extra: Record<string, unknown> = {}) =>
  ({
    messageId: 'm1',
    conversationId: 'c1',
    text: 'Alex switched the model to Model B',
    isCreatedByUser: true,
    ...extra,
  }) as TMessage;

describe('collabSystemLine', () => {
  it('reads the line of a shared chat settings message', () => {
    expect(
      collabSystemLine(
        message({ metadata: { collabSystem: { text: 'Alex switched the model to Model B' } } }),
      ),
    ).toBe('Alex switched the model to Model B');
  });

  it('falls back to the message text when the line carries none', () => {
    expect(collabSystemLine(message({ metadata: { collabSystem: { kind: 'model' } } }))).toBe(
      'Alex switched the model to Model B',
    );
  });

  it('is null for every other message', () => {
    expect(collabSystemLine(message())).toBeNull();
    expect(collabSystemLine(message({ metadata: { personaId: 'p1' } }))).toBeNull();
    expect(collabSystemLine(undefined)).toBeNull();
  });
});
