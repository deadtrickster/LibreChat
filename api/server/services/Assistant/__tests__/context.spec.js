const {
  labelOf,
  matchContextCommand,
  isReminderRequest,
  currentTopic,
  defaultMode,
  clampMinutes,
} = require('../context');

describe('context rules', () => {
  it('names a topic by its first words, cut at a word', () => {
    expect(labelOf('  capital of   France? ')).toBe('capital of France?');
    expect(
      labelOf('please tell me everything you know about the history of the Roman empire'),
    ).toBe('please tell me everything you know about the…');
    expect(labelOf('')).toBeNull();
  });

  it.each([
    ['new topic', 'new', ''],
    ['New topic, what is a carp?', 'new', 'what is a carp?'],
    ['Start over. Timer 5 minutes', 'new', 'Timer 5 minutes'],
    ['новая тема', 'new', ''],
    ['Neues Thema: wie spät ist es', 'new', 'wie spät ist es'],
    ['continue', 'continue', ''],
    ['продолжай, а что дальше', 'continue', 'а что дальше'],
    ['mach weiter', 'continue', ''],
  ])('reads "%s" as a command', (text, mode, rest) => {
    expect(matchContextCommand(text)).toMatchObject({ mode, rest });
  });

  it('names the language of a bare command', () => {
    expect(matchContextCommand('neues Thema').lang).toBe('de');
    expect(matchContextCommand('продолжай').lang).toBe('ru');
    expect(matchContextCommand('continue').lang).toBe('en');
  });

  it('only at the start of the utterance', () => {
    expect(matchContextCommand('please continue the story')).toBeNull();
    expect(matchContextCommand('what is a new topic')).toBeNull();
    expect(matchContextCommand('continued fractions')).toBeNull();
  });

  it.each([
    'remind me to call mum at 5',
    'set an alarm for 7',
    'wake me at 6:30',
    'напомни купить хлеб',
    'поставь будильник на 7',
    'erinnere mich an die Wäsche',
    'stell den Wecker auf 7',
  ])('takes "%s" as a single-shot reminder request', (text) => {
    expect(isReminderRequest(text)).toBe(true);
  });

  it('does not take questions about reminders for a request', () => {
    expect(isReminderRequest('what is a reminder in music?')).toBe(false);
  });

  it('picks the latest topic, skipping single-shot turns, and continues within N minutes', () => {
    const at = (min) => new Date(Date.UTC(2026, 11, 24, 12, min)).toISOString();
    const rows = [
      { createdAt: at(0), context: { id: 'a', label: 'owls' } },
      { createdAt: at(1), context: { id: 'b', label: null } },
      { createdAt: at(2), context: { id: 'b', label: 'bats' } },
      { createdAt: at(3), context: { id: 'r', label: 'timer', singleShot: true } },
      { createdAt: at(4), text: 'no context' },
    ];
    const current = currentTopic(rows);
    expect(current).toEqual({ id: 'b', label: 'bats', lastAt: at(2) });
    expect(defaultMode(current, Date.parse(at(11)), 10)).toBe('continue');
    expect(defaultMode(current, Date.parse(at(12)), 10)).toBe('new');
    expect(defaultMode(null, Date.parse(at(1)), 10)).toBe('new');
  });

  it('keeps N between 1 and 240 minutes', () => {
    expect(clampMinutes(0)).toBe(1);
    expect(clampMinutes(1000)).toBe(240);
    expect(clampMinutes('abc')).toBe(10);
  });
});
