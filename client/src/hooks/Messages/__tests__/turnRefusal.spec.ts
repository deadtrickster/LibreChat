import type { TurnRefusal } from '@librechat/chat/react';
import type { TranslationKeys } from '~/hooks';
import { refusedTurn, startFailureRefusal, turnRefusalSentence } from '../turnRefusal';

const localize = (key: TranslationKeys) => `t:${key}`;

describe('turnRefusalSentence', () => {
  it('names a refusal the composer made in the words a person reads', () => {
    expect(turnRefusalSentence({ code: 'busy' }, localize)).toBe('t:com_ui_turn_not_sent_busy');
    expect(turnRefusalSentence({ code: 'start_failed', text: 'hi' }, localize)).toBe(
      't:com_ui_turn_not_sent_start_failed',
    );
  });

  it('shows the server’s own sentence only when the server refused in words of its own', () => {
    const refused: TurnRefusal = { code: 'refused', detail: 'This chat is read-only.' };
    expect(turnRefusalSentence(refused, localize)).toBe('This chat is read-only.');
    expect(turnRefusalSentence({ code: 'refused' }, localize)).toBe('t:com_ui_turn_not_sent');
    expect(turnRefusalSentence({ code: 'collab_busy', detail: 'ignored' }, localize)).toBe(
      't:com_error_collab_busy',
    );
  });
});

describe('refusedTurn', () => {
  it('reads a named refusal code from the response body', () => {
    expect(refusedTurn({ response: { data: { type: 'collab_busy' } } })).toEqual({
      code: 'collab_busy',
    });
    expect(refusedTurn({ response: { data: { error: 'collab_not_addressed' } } })).toEqual({
      code: 'collab_not_addressed',
    });
  });

  it('keeps the server’s own words when the refusal has no named code', () => {
    expect(refusedTurn({ response: { data: { message: 'Not authorized' } } })).toEqual({
      code: 'refused',
      detail: 'Not authorized',
    });
    expect(refusedTurn(new Error('network down'))).toEqual({ code: 'refused' });
  });
});

describe('startFailureRefusal', () => {
  it('keeps only the codes this chat names, and carries the words that never left', () => {
    expect(startFailureRefusal({ type: 'collab_not_addressed' }, 'my draft')).toEqual({
      code: 'collab_not_addressed',
      text: 'my draft',
    });
    expect(startFailureRefusal({ message: 'Not authorized' }, 'my draft')).toBeNull();
    expect(startFailureRefusal({ type: 'collab_busy' })).toEqual({ code: 'collab_busy' });
  });
});
