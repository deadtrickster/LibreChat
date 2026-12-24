import { getOpenAIConfig } from '~/endpoints/openai/config';
import { LETIBOT_FENCES } from './fences';
import { withLetibotFollowKwargs } from './follow';

describe('the fences a letibot completion asks for', () => {
  it('lists the fences this fork reads: the media fence is one', () => {
    expect(LETIBOT_FENCES).toContain('letibot-media');
  });

  it('sends them in the completion body, under the body own `letibot` field', () => {
    const { llmConfig } = getOpenAIConfig(
      'key',
      {
        addParams: { letibot: { fences: [...LETIBOT_FENCES] } },
        modelOptions: { model: 'e2e-session@staging' },
      },
      'letibot',
    );

    expect(llmConfig.modelKwargs).toEqual({ letibot: { fences: ['letibot-media'] } });
  });

  it('keeps them on a follow-on turn, beside its follow marker', () => {
    const [agent] = withLetibotFollowKwargs([
      { model_parameters: { modelKwargs: { letibot: { fences: [...LETIBOT_FENCES] } } } },
    ]);

    expect(agent.model_parameters).toEqual({
      modelKwargs: { letibot: { fences: ['letibot-media'], follow: true } },
    });
  });
});
