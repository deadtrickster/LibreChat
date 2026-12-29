import { ContentTypes } from 'librechat-data-provider';
import type { TMessage, TMessageContentParts } from 'librechat-data-provider';
import { continuesAuthor, isQuietTurn } from '../quiet';

const text = (value: string) => ({ type: ContentTypes.TEXT, text: value }) as TMessageContentParts;
const notice = (kind: string, level = 'info') =>
  ({
    type: ContentTypes.NOTICE,
    [ContentTypes.NOTICE]: { version: 1, level, kind, text: `${kind} line` },
  }) as unknown as TMessageContentParts;
const turn = (content: TMessageContentParts[], wake = false): TMessage =>
  ({
    messageId: 'm',
    isCreatedByUser: false,
    content,
    metadata: wake ? { letibotWake: true } : undefined,
  }) as unknown as TMessage;

describe('isQuietTurn', () => {
  it('holds a turn of notices alone', () => {
    expect(isQuietTurn(turn([notice('restart')]))).toBe(true);
    expect(isQuietTurn(turn([notice('provider', 'error'), text('  ')]))).toBe(true);
  });

  it('holds a wake turn the chat folds whole', () => {
    expect(isQuietTurn(turn([notice('room'), text('Nothing pending.')], true))).toBe(true);
  });

  it('keeps the actions on a reply', () => {
    expect(isQuietTurn(turn([text('Landed main.')]))).toBe(false);
    expect(isQuietTurn(turn([notice('room'), text('Landed main.')]))).toBe(false);
    expect(isQuietTurn(turn([notice('prompt'), text('Done.')], true))).toBe(false);
    expect(isQuietTurn(turn([]))).toBe(false);
  });

  it('never holds a person’s turn', () => {
    const own = { ...turn([notice('restart')]), isCreatedByUser: true } as TMessage;
    expect(isQuietTurn(own)).toBe(false);
  });
});

describe('continuesAuthor', () => {
  const from = (sender: string, extra: Partial<TMessage> = {}): TMessage =>
    ({ ...turn([notice('restart')], true), sender, endpoint: 'letibot', ...extra }) as TMessage;

  it("joins a wake turn to the same session's row above", () => {
    expect(continuesAuthor(from('s@box', { metadata: undefined }), from('s@box'))).toBe(true);
    expect(continuesAuthor(from('s@box'), from('s@box'))).toBe(true);
  });

  it('keeps a header after a prompt, another author or for a reply', () => {
    expect(continuesAuthor(undefined, from('s@box'))).toBe(false);
    expect(continuesAuthor(from('s@box', { isCreatedByUser: true }), from('s@box'))).toBe(false);
    expect(continuesAuthor(from('t@box'), from('s@box'))).toBe(false);
    expect(continuesAuthor(from('s@box'), from('s@box', { metadata: undefined }))).toBe(false);
  });
});
