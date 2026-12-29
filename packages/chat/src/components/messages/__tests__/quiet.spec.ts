import { ContentTypes } from 'librechat-data-provider';
import type { TMessage, TMessageContentParts } from 'librechat-data-provider';
import { continuesAuthor, foldWakeRuns, isQuietTurn } from '../quiet';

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

describe('foldWakeRuns', () => {
  const at = (id: string, extra: Partial<TMessage> = {}) => ({
    message: {
      ...turn([notice(id)], true),
      messageId: id,
      sender: 's@box',
      endpoint: 'letibot',
      ...extra,
    } as TMessage,
  });
  const prompt = at('u1', { isCreatedByUser: true, metadata: undefined });
  const reply = at('a1', { metadata: undefined, content: [text('Landed main.')] });

  it('draws the wakes after a reply inside it, in order', () => {
    const out = foldWakeRuns([prompt, reply, at('w1'), at('w2'), at('w3')]);
    expect(out.map((row) => row?.message.messageId ?? null)).toEqual([
      'u1',
      'a1',
      null,
      null,
      null,
    ]);
    expect(out[1]?.message.content).toEqual([
      text('Landed main.'),
      notice('w1'),
      notice('w2'),
      notice('w3'),
    ]);
    /** The stored reply is left as it was. */
    expect(reply.message.content).toHaveLength(1);
  });

  it('leaves a lone row, another author and an edited reply apart', () => {
    expect(foldWakeRuns([prompt, reply])).toEqual([prompt, reply]);
    const other = at('w1', { sender: 't@box' });
    expect(foldWakeRuns([prompt, reply, other])).toEqual([prompt, reply, other]);
    const rows = [prompt, reply, at('w1')];
    expect(foldWakeRuns(rows, 'a1')).toEqual(rows);
  });
});
