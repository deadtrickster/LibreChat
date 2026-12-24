import { lostLetibotReply } from './letibotRecover';

const DEADLINE =
  'The model provider could not complete this request.\n{"type":"upstream_model_error","message":"no turn end before the stream\'s deadline; the session still has the message - this head detached without interrupting it"}';
const fence = (body: unknown) => ['```letibot-notice', JSON.stringify(body), '```'].join('\n');
const CONTINUES = fence({
  version: 1,
  level: 'info',
  code: 'turn_continues',
  text: 'the session is still working; the rest of this turn arrives in the chat',
  model: '',
  since_ms: 1800000,
});

describe('lostLetibotReply', () => {
  test('the old deadline error, as an error part or as the message text', () => {
    expect(lostLetibotReply({ content: [{ type: 'error', error: DEADLINE }] })).toBe('deadline');
    expect(lostLetibotReply({ error: true, text: DEADLINE })).toBe('deadline');
  });

  test('a turn_continues notice only when nothing followed it', () => {
    expect(
      lostLetibotReply({ content: [{ type: 'text', text: `Working.\n\n${CONTINUES}` }] }),
    ).toBe('continues');
    expect(
      lostLetibotReply({ content: [{ type: 'text', text: `Working.\n\n${CONTINUES}\n\nDone.` }] }),
    ).toBeNull();
  });

  test('a real failure, a whole reply and a person are not lost replies', () => {
    expect(lostLetibotReply({ content: [{ type: 'error', error: 'rate limited' }] })).toBeNull();
    expect(lostLetibotReply({ content: [{ type: 'text', text: 'All done.' }] })).toBeNull();
    expect(lostLetibotReply({ isCreatedByUser: true, error: true, text: DEADLINE })).toBeNull();
    expect(lostLetibotReply(null)).toBeNull();
  });
});
