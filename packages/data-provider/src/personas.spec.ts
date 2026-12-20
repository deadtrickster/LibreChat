import { addressedPersona, detectLanguage, isQuestion, personaNameForms } from './personas';

const vega = { personaId: 'vega', name: 'Vega', homeConversationId: 'home-vega' };
const neo = { personaId: 'neo', name: 'Neo', homeConversationId: 'home-neo' };
const both = [vega, neo];

const who = (text: string, personas = both, conversationId?: string) => {
  const hit = addressedPersona(text, personas, { conversationId });
  return hit ? `${hit.persona.personaId}:${hit.reason}` : null;
};

describe('addressedPersona', () => {
  test('an @mention addresses the persona anywhere in the message', () => {
    expect(who('what do you think @Vega?')).toBe('vega:mention');
    expect(who('@neo hi')).toBe('neo:mention');
    expect(who('mail me at x@vega.com')).toBeNull();
  });

  test('the name at the start addresses it in English and German', () => {
    expect(who('Vega, what is the time?')).toBe('vega:name');
    expect(who('vega what is the time')).toBe('vega:name');
    expect(who('Hey Vega, play a song')).toBe('vega:name');
    expect(who('OK Vega: lights off')).toBe('vega:name');
    expect(who('Vega, wie spät ist es?')).toBe('vega:name');
    expect(who('Hallo Vega, erzähl mir einen Witz')).toBe('vega:name');
  });

  test('the Cyrillic name addresses it, in any case and the short vocative', () => {
    expect(who('Вега, сколько лап у паука?')).toBe('vega:name');
    expect(who('вега расскажи сказку')).toBe('vega:name');
    expect(who('Привет, Вега!')).toBe('vega:name');
    expect(who('Эй Вега, ты тут?')).toBe('vega:name');
    expect(who('Вег, а Вег, ты спишь?')).toBe('vega:name');
    expect(who('Веге вопрос: почему небо синее?')).toBe('vega:name');
    expect(who('Вегу спроси')).toBe('vega:name');
    expect(who('Нео, ты где?')).toBe('neo:name');
  });

  test('the name closing a sentence addresses it', () => {
    expect(who('how are you, Vega?')).toBe('vega:name');
    expect(who('спокойной ночи, Вега!')).toBe('vega:name');
  });

  test('talking about a persona is not addressing it', () => {
    expect(who('I told Vega about it yesterday')).toBeNull();
    expect(who('мы с Вегой играли')).toBeNull();
    expect(who('Vegas is a city')).toBeNull();
    expect(who('Вегетарианский суп')).toBeNull();
  });

  test('its home chat addresses it', () => {
    expect(who('anything at all', [vega], 'home-vega')).toBe('vega:home');
  });

  test('the only persona present is addressed by a question', () => {
    expect(who('what is a black hole?', [vega])).toBe('vega:only');
    expect(who('почему трава зелёная', [vega])).toBe('vega:only');
    expect(who('Warum ist der Himmel blau', [vega])).toBe('vega:only');
    expect(who('ok, see you later', [vega])).toBeNull();
    expect(who('what is a black hole?', both)).toBeNull();
  });

  test('the first persona named wins', () => {
    expect(who('Neo, ask @Vega')).toBe('neo:name');
  });
});

describe('personaNameForms', () => {
  test('a Latin name gets its Cyrillic form and the other way round', () => {
    expect(personaNameForms('Vega')).toEqual(expect.arrayContaining(['vega', 'вега']));
    expect(personaNameForms('Вега')).toEqual(expect.arrayContaining(['вега', 'vega']));
    expect(personaNameForms('Jarvis')).toEqual(expect.arrayContaining(['джарвис']));
  });
});

describe('detectLanguage', () => {
  test('ru, en and de', () => {
    expect(detectLanguage('Вега, сколько лап у паука?')).toBe('ru');
    expect(detectLanguage('Vega, how many legs does a spider have?')).toBe('en');
    expect(detectLanguage('Vega, wie viele Beine hat eine Spinne?')).toBe('de');
    expect(detectLanguage('Was ist das?')).toBe('de');
    expect(detectLanguage('What was that?')).toBe('en');
    expect(detectLanguage('Schöne Grüße')).toBe('de');
    expect(detectLanguage('   ')).toBeNull();
  });
});

describe('isQuestion', () => {
  test('a question mark or a question word', () => {
    expect(isQuestion('is it raining?')).toBe(true);
    expect(isQuestion('how do magnets work')).toBe(true);
    expect(isQuestion('сколько времени')).toBe(true);
    expect(isQuestion('wie geht es dir')).toBe(true);
    expect(isQuestion('good night')).toBe(false);
  });
});
