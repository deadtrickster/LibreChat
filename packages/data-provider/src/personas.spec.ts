import {
  addressedBot,
  addressedPersona,
  detectLanguage,
  isQuestion,
  personaNameForms,
  resolveMentions,
} from './personas';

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

describe('resolveMentions', () => {
  const alex = { userId: 'u-tim', name: 'Alex', username: 'tim' };
  const anna = { userId: 'u-anna', name: 'Anna' };
  const ann = { userId: 'u-ann', name: 'Ann' };
  const people = [alex, anna, ann];

  test('a typed @name resolves for a person in the chat or the contacts', () => {
    const hit = resolveMentions('@Alex куку', { people });
    expect(hit.people).toEqual([alex]);
    expect(hit.personas).toEqual([]);
    expect(hit.unresolved).toEqual([]);
  });

  test('matching is case-insensitive, on the username too, Cyrillic included', () => {
    expect(resolveMentions('@alex hi', { people }).people).toEqual([alex]);
    expect(resolveMentions('@TIM hello', { people }).people).toEqual([alex]);
    const vasya = { userId: 'u-v', name: 'Вася', username: 'vasya' };
    expect(resolveMentions('@вася привет', { people: [vasya] }).people).toEqual([vasya]);
    expect(resolveMentions('@Вася, привет!', { people: [vasya] }).people).toEqual([vasya]);
  });

  test('a mention needs a word boundary, so @Ann is not inside @Anna', () => {
    const hit = resolveMentions('@Anna hi', { people });
    expect(hit.people).toEqual([anna]);
    expect(hit.unresolved).toEqual([]);
    expect(resolveMentions('@Ann hi', { people }).people).toEqual([ann]);
  });

  test('an @ that names nobody is unresolved', () => {
    const hit = resolveMentions('@Nobody hi @Alex', { people });
    expect(hit.people).toEqual([alex]);
    expect(hit.unresolved).toEqual(['@Nobody']);
  });

  test('a persona mention is kept apart from people', () => {
    const hit = resolveMentions('@Vega and @Alex', { people, personas: [vega] });
    expect(hit.people).toEqual([alex]);
    expect(hit.personas).toEqual([vega]);
    expect(hit.unresolved).toEqual([]);
  });

  test('a name with a space matches whole; an email address is not a mention', () => {
    const iliia = { userId: 'u-i', name: 'Iliia Khaprov', username: 'iliia' };
    expect(resolveMentions('@Iliia Khaprov ping', { people: [iliia] }).people).toEqual([iliia]);
    expect(resolveMentions('mail x@Alex.com', { people })).toEqual({
      people: [],
      personas: [],
      unresolved: [],
    });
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

describe('persona handle and aliases', () => {
  const darwin = {
    personaId: 'darwin',
    name: 'Mister Darwin Strix',
    handle: 'Darwin',
    aliases: ['Darwin', 'Дарвин', 'Strix', 'Стрикс', 'Mister Darwin', 'Мистер Дарвин'],
  };
  const who = (text: string) => {
    const hit = addressedPersona(text, [darwin]);
    return hit ? `${hit.persona.personaId}:${hit.reason}` : null;
  };

  test('a handle, an alias or the name addresses it, Russian case forms included', () => {
    expect(who('@Darwin, what is gravity?')).toBe('darwin:mention');
    expect(who('Дарвин, расскажи про горы')).toBe('darwin:name');
    expect(who('Дарвину вопрос: откуда ветер?')).toBe('darwin:name');
    expect(who('Strix, are you there?')).toBe('darwin:name');
    expect(who('Стрикс, ты тут?')).toBe('darwin:name');
    expect(who('Mister Darwin, hello')).toBe('darwin:name');
    expect(who('Мистер Дарвин, доброе утро')).toBe('darwin:name');
  });

  test('talking about it in the middle is not addressing it', () => {
    expect(who('I asked Darwin about it yesterday')).toBeNull();
    expect(who('Darwin studied worms')).toBe('darwin:name');
    expect(who('мы читали про Дарвина')).toBeNull();
  });

  test('a typed @handle resolves as the persona', () => {
    const hit = resolveMentions('@Darwin and @Alex', {
      people: [{ userId: 'u-a', name: 'Alex' }],
      personas: [darwin],
    });
    expect(hit.personas).toEqual([darwin]);
    expect(hit.unresolved).toEqual([]);
  });
});

describe('addressedBot', () => {
  test('@bot, @ai, @бот and the model label address the chat’s model', () => {
    expect(addressedBot('@bot what is 2+2')).toEqual({ reason: 'mention' });
    expect(addressedBot('@AI tell me')).toEqual({ reason: 'mention' });
    expect(addressedBot('@бот, переведи')).toEqual({ reason: 'mention' });
    expect(addressedBot('@ModelX hi', { modelLabel: 'ModelX' })).toEqual({ reason: 'mention' });
  });

  test('a spoken name at the start or the closing addresses it in any language', () => {
    expect(addressedBot('Bot, переведи это')).toEqual({ reason: 'name' });
    expect(addressedBot('Бот, переведи это')).toEqual({ reason: 'name' });
    expect(addressedBot('Hey bot what is 2+2')).toEqual({ reason: 'name' });
    expect(addressedBot('Hallo Bot, wie spät ist es?')).toEqual({ reason: 'name' });
    expect(addressedBot('what is 2+2, бот?')).toEqual({ reason: 'name' });
  });

  test('a message that addresses nobody is not an address', () => {
    expect(addressedBot('мам, смотри, что я нарисовал')).toBeNull();
    expect(addressedBot('I told bot about it yesterday')).toBeNull();
    expect(addressedBot('Vega is a star')).toBeNull();
    expect(addressedBot('what is 2+2?')).toBeNull();
    expect(addressedBot('   ')).toBeNull();
  });
});
