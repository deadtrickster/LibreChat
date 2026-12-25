import { fireEvent, render, screen } from '@testing-library/react';
import EmojiPicker from '../Rooms/EmojiPicker';
import { insertEmoji, pickerEmoji, recentEmoji, rememberEmoji } from '../Rooms/emoji';

jest.mock('~/hooks', () => ({ useLocalize: () => (key: string) => key }));

describe('room emoji picker', () => {
  beforeEach(() => localStorage.clear());

  test('recent emoji come first, newest first, each once', () => {
    rememberEmoji('👍');
    rememberEmoji('🌻');
    rememberEmoji('👍');
    expect(recentEmoji()).toEqual(['👍', '🌻']);
    const list = pickerEmoji('', recentEmoji());
    expect(list.slice(0, 2).map((e) => e.emoji)).toEqual(['👍', '🌻']);
    expect(list.filter((e) => e.emoji === '👍')).toHaveLength(1);
  });

  test('a search filters by code, colons or not', () => {
    expect(pickerEmoji(':sunfl', []).map((e) => e.emoji)).toEqual(['🌻']);
    expect(pickerEmoji('nothing-like-this', [])).toEqual([]);
  });

  test('inserts at the selection and puts the caret after it', () => {
    expect(insertEmoji('ab cd', 3, 3, '👍')).toEqual({ text: 'ab 👍cd', caret: 5 });
    expect(insertEmoji('ab cd', 0, 2, '👍')).toEqual({ text: '👍 cd', caret: 2 });
  });

  test('a tap picks; Enter in the search picks the first; Escape closes', () => {
    const onPick = jest.fn();
    const onClose = jest.fn();
    render(<EmojiPicker room="host" onPick={onPick} onClose={onClose} />);
    const search = screen.getByTestId('letibot-room-emoji-search');
    expect(search).toHaveFocus();
    fireEvent.click(screen.getAllByTestId('letibot-room-emoji-pick')[0]);
    expect(onPick).toHaveBeenCalledTimes(1);
    fireEvent.change(search, { target: { value: 'clap' } });
    fireEvent.keyDown(search, { key: 'Enter' });
    expect(onPick).toHaveBeenLastCalledWith('👏');
    fireEvent.keyDown(search, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
