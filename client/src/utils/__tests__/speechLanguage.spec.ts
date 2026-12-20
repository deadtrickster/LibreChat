import { detectSpeechLanguage } from '../speechLanguage';
import {
  pickPersonaVoice,
  personaVoiceForText,
  voiceForMessage,
  rememberPersonaMessage,
} from '../personaVoice';

describe('detectSpeechLanguage', () => {
  test.each([
    ['Привет! Меня зовут Вега.', 'ru'],
    ['Hi! My name is Vega, and I am happy to meet you.', 'en'],
    ['Hallo! Ich heiße Vega und freue mich, dich kennenzulernen.', 'de'],
    ['Das ist gut, danke schön.', 'de'],
    ['What is the weather like today?', 'en'],
    ['Собака по-немецки - der Hund, а кошка - die Katze.', 'ru'],
    ['Say "собака" in English: dog. The word for cat is cat, and you can try it now.', 'en'],
    ['Запусти `npm run build --watch`, и всё заработает.', 'ru'],
    ['Schau mal hier: https://example.com/a/b/c/the-and-of', 'de'],
  ])('%s -> %s', (text, lang) => {
    expect(detectSpeechLanguage(text)).toBe(lang);
  });

  test('text without letters keeps the fallback', () => {
    expect(detectSpeechLanguage('42 + 7 = 49', 'de')).toBe('de');
    expect(detectSpeechLanguage('🙂', 'ru')).toBe('ru');
  });
});

describe('persona voices', () => {
  const voices = { ru: 'ru-silero-xenia', en: 'en-emma', de: 'de-female' };

  test('the voice follows the language of the text', () => {
    expect(personaVoiceForText(voices, 'Привет, как дела?', 'en-heart')).toBe('ru-silero-xenia');
    expect(personaVoiceForText(voices, 'Hello there, how are you?', 'en-heart')).toBe('en-emma');
    expect(personaVoiceForText(voices, 'Wie geht es dir heute?', 'en-heart')).toBe('de-female');
  });

  test('a missing language falls back to the all-languages voice, then the app voice', () => {
    expect(pickPersonaVoice({ ru: 'ru-male', all: 'de-f-design' }, 'en', 'en-heart')).toBe(
      'de-f-design',
    );
    expect(pickPersonaVoice({ ru: 'ru-male' }, 'de', 'en-heart')).toBe('en-heart');
    expect(pickPersonaVoice(null, 'ru', 'en-heart')).toBe('en-heart');
  });

  test('a remembered persona message reads with the persona voice, others with the app voice', () => {
    rememberPersonaMessage('m-vega', voices);
    expect(voiceForMessage('m-vega', 'Guten Morgen, wie geht es dir?', 'en-heart')).toBe(
      'de-female',
    );
    expect(voiceForMessage('m-other', 'Guten Morgen, wie geht es dir?', 'en-heart')).toBe(
      'en-heart',
    );
  });
});
