import type { TMessage } from 'librechat-data-provider';
import { shouldStartFollow } from '../follow';

const msg = (over: Partial<TMessage>): TMessage =>
  ({ messageId: 'm-1', parentMessageId: 'm-0', text: '', ...over }) as TMessage;

const assistant = msg({ isCreatedByUser: false });
const user = msg({ messageId: 'm-2', isCreatedByUser: true });

test('an answer that unblocked the session follows', () => {
  expect(shouldStartFollow({ follow: true, messages: [user, assistant] })).toBe(true);
});

test('an answer that unblocked nothing follows', () => {
  expect(shouldStartFollow({ follow: false, messages: [user, assistant] })).toBe(false);
});

test('a prompt the user sent in the meantime owns the next completion', () => {
  expect(shouldStartFollow({ follow: true, messages: [assistant, user] })).toBe(false);
});

test('a conversation with nothing in it has no turn to continue', () => {
  expect(shouldStartFollow({ follow: true, messages: [] })).toBe(false);
  expect(shouldStartFollow({ follow: true, messages: undefined })).toBe(false);
});

test('a generation already in flight is not interrupted by a follow', () => {
  expect(shouldStartFollow({ follow: true, messages: [assistant], generating: true })).toBe(false);
});
