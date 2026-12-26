/**
 * @jest-environment jsdom
 */
import { render, screen } from '@testing-library/react';
import { Constants, ContentTypes } from 'librechat-data-provider';
import type { TMessage } from 'librechat-data-provider';
import { initEnglish } from '../../../__fixtures__/i18n';
import LetibotNoReply, { isSilentLetibotTurn } from '../LetibotNoReply';

beforeAll(initEnglish);

/** A saved letibot turn whose reply was empty: the row exists, its parts do not. */
const silent = {
  messageId: 'assistant-1',
  conversationId: 'convo-1',
  isCreatedByUser: false,
  endpoint: 'letibot',
  model: 'session-1',
  text: '',
  content: [],
} as unknown as TMessage;

describe('isSilentLetibotTurn', () => {
  it('names a saved letibot turn that holds nothing to read', () => {
    expect(isSilentLetibotTurn(silent, false)).toBe(true);
  });

  it('takes the endpoint from the conversation when the row does not carry one', () => {
    expect(isSilentLetibotTurn({ ...silent, endpoint: undefined }, false, 'letibot')).toBe(true);
    expect(isSilentLetibotTurn({ ...silent, endpoint: undefined }, false, 'agents')).toBe(false);
  });

  it('leaves a running turn alone: its text still has somewhere to arrive', () => {
    expect(isSilentLetibotTurn(silent, true)).toBe(false);
  });

  it('leaves a turn with anything readable, or with a notice of its own, alone', () => {
    expect(isSilentLetibotTurn({ ...silent, text: 'Done.' }, false)).toBe(false);
    expect(isSilentLetibotTurn({ ...silent, content: [{ type: ContentTypes.TEXT }] }, false)).toBe(
      false,
    );
    expect(isSilentLetibotTurn({ ...silent, unfinished: true }, false)).toBe(false);
    expect(
      isSilentLetibotTurn(
        {
          ...silent,
          unfinished: true,
          finish_reason: Constants.TOOL_CALL_LIMIT_FINISH_REASON as string,
        },
        false,
      ),
    ).toBe(false);
    expect(isSilentLetibotTurn({ ...silent, error: true }, false)).toBe(false);
    expect(isSilentLetibotTurn({ ...silent, isCreatedByUser: true }, false)).toBe(false);
  });

  it('leaves a wake turn that holds only its delivery alone', () => {
    const notice = { type: 'notice', notice: { level: 'info', kind: 'daemon', text: 'restarted' } };
    expect(
      isSilentLetibotTurn(
        { ...silent, content: [notice], metadata: { letibotWake: true } } as never,
        false,
      ),
    ).toBe(false);
  });

  it('names a turn that left only a notice: a notice is not a reply', () => {
    const notice = { type: 'notice', notice: { level: 'warn', text: 'The provider stalled' } };
    expect(isSilentLetibotTurn({ ...silent, content: [notice] } as never, false)).toBe(true);
    expect(
      isSilentLetibotTurn(
        { ...silent, content: [notice, { type: 'text', text: 'Done.' }] } as never,
        false,
      ),
    ).toBe(false);
  });

  it('is quiet on a plain endpoint that saved no parts', () => {
    expect(isSilentLetibotTurn({ ...silent, endpoint: 'OpenAI' }, false)).toBe(false);
  });
});

describe('LetibotNoReply', () => {
  it('states the missing reply in one line', () => {
    render(<LetibotNoReply />);
    expect(screen.getByTestId('letibot-no-reply')).toHaveTextContent(
      'The session ended its turn without a reply.',
    );
  });
});
