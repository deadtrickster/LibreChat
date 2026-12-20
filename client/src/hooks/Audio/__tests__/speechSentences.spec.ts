import { nextSpeechCut } from '../speechSentences';

const firstPiece = (text: string) => text.slice(0, nextSpeechCut(text, 0, false, true)).trim();

describe('nextSpeechCut', () => {
  test('a streamed text is speakable from its first whole sentence', () => {
    expect(firstPiece('Привет! Меня зовут Вега, и я')).toBe('Привет!');
    expect(firstPiece('Hi there. I am Vega and')).toBe('Hi there.');
  });

  test('nothing is speakable before the first sentence ends', () => {
    expect(nextSpeechCut('Привет, меня зовут', 0, false, true)).toBe(0);
    // The next word decides: "Vega." may still be "Vega.com".
    expect(nextSpeechCut('Ich bin Vega.', 0, false, true)).toBe(0);
  });

  test('abbreviations, numbers and list markers do not end a sentence', () => {
    expect(firstPiece('Возьми 1 ст. л. соли. Потом налей воды')).toBe('Возьми 1 ст. л. соли.');
    expect(firstPiece('Das ist z. B. ein Hund. Und')).toBe('Das ist z. B. ein Hund.');
    expect(firstPiece('Ask Dr. Smith today. He')).toBe('Ask Dr. Smith today.');
    expect(firstPiece('Version 3.5 is out. Try')).toBe('Version 3.5 is out.');
    expect(firstPiece('Шаги: 1. Открой окно. Потом')).toBe('Шаги: 1. Открой окно.');
  });

  test('an ellipsis followed by lowercase continues the sentence', () => {
    expect(firstPiece('Hmm... let me think. Okay')).toBe('Hmm... let me think.');
  });

  test('a line break ends a piece', () => {
    expect(firstPiece('Список покупок\n- молоко')).toBe('Список покупок');
  });

  test('later pieces take every whole sentence so far', () => {
    const text = 'One. Two! Three? Four';
    const first = nextSpeechCut(text, 0, false, true);
    expect(text.slice(0, first).trim()).toBe('One.');
    expect(text.slice(first, nextSpeechCut(text, first, false)).trim()).toBe('Two! Three?');
  });

  test('a done text is speakable to the end', () => {
    expect(nextSpeechCut('Ich bin Vega.', 0, true)).toBe('Ich bin Vega.'.length);
  });
});
