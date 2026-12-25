import {
  echoesTitleInstructions,
  firstWordsTitle,
  guardGeneratedTitle,
  isLowContentMessage,
} from './titleFallback';

describe('isLowContentMessage', () => {
  it.each(['', 'hi', 'hello', '???', 'asdf', 'bot bot bot bot', '👍 ok', 'да нет'])(
    'calls %p low content',
    (text) => {
      expect(isLowContentMessage(text)).toBe(true);
    },
  );

  it.each([
    'How do I plan a trip to Lisbon in May?',
    'Напиши стихотворение про зимний лес',
    'fix the flaky login test',
  ])('lets %p through', (text) => {
    expect(isLowContentMessage(text)).toBe(false);
  });

  it('does not count code fences and addresses as words', () => {
    expect(isLowContentMessage('```\nconst a = 1; const b = 2;\n``` https://example.test/x')).toBe(
      true,
    );
  });
});

describe('firstWordsTitle', () => {
  it('keeps the first six words, capitalized', () => {
    expect(firstWordsTitle('please help me write a letter to my landlord today')).toBe(
      'Please help me write a letter',
    );
  });

  it('stops before forty characters', () => {
    const title = firstWordsTitle('internationalization localization accessibility performance');
    expect([...title].length).toBeLessThanOrEqual(40);
    expect(title).toBe('Internationalization localization');
  });

  it('cuts one long word to forty characters', () => {
    expect(firstWordsTitle('a'.repeat(60))).toBe('A' + 'a'.repeat(39));
  });

  it('drops punctuation and is empty when there are no words', () => {
    expect(firstWordsTitle('hi!!!')).toBe('Hi');
    expect(firstWordsTitle('?!... 👍')).toBe('');
  });
});

describe('echoesTitleInstructions', () => {
  it.each(['Title Conversation', 'Untitled Conversation', 'Concise Summary', 'Название беседы'])(
    'catches %p',
    (title) => {
      expect(echoesTitleInstructions(title, 'asdf')).toBe(true);
    },
  );

  it('accepts an instruction word the message used itself', () => {
    expect(echoesTitleInstructions('Conversation Design Tips', 'tips on conversation design')).toBe(
      false,
    );
  });

  it('keeps a hyphenated title with one such word', () => {
    expect(echoesTitleInstructions('BLOCKED-TITLE', 'asdf')).toBe(false);
  });

  it('catches a title that is one instruction word', () => {
    expect(echoesTitleInstructions('Title', 'asdf')).toBe(true);
  });

  it('keeps an ordinary title with one such word', () => {
    expect(echoesTitleInstructions('Book Title Ideas', 'names for my novel')).toBe(false);
  });

  it('accepts an ordinary title', () => {
    expect(echoesTitleInstructions('Lisbon Trip Planning', 'plan a trip to lisbon')).toBe(false);
  });
});

describe('guardGeneratedTitle', () => {
  it('keeps a good title', () => {
    expect(guardGeneratedTitle('plan a trip to lisbon', 'Lisbon Trip')).toBe('Lisbon Trip');
  });

  it('replaces an echoed title with the first words', () => {
    expect(guardGeneratedTitle('just testing the thing here', 'Title Conversation')).toBe(
      'Just testing the thing here',
    );
  });

  it('is empty when nothing usable is left', () => {
    expect(guardGeneratedTitle('...', 'Title Conversation')).toBe('');
    expect(guardGeneratedTitle('...', '')).toBe('');
  });
});
