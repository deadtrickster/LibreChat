import { isLetibotFollowRequest, withLetibotFollowKwargs } from './follow';

describe('isLetibotFollowRequest', () => {
  it('reads the marker the chat sends', () => {
    expect(isLetibotFollowRequest({ letibot: { follow: true } })).toBe(true);
  });

  it('is not a follow without the marker, or with anything else in its place', () => {
    expect(isLetibotFollowRequest(undefined)).toBe(false);
    expect(isLetibotFollowRequest(null)).toBe(false);
    expect(isLetibotFollowRequest({})).toBe(false);
    expect(isLetibotFollowRequest({ letibot: {} })).toBe(false);
    expect(isLetibotFollowRequest({ letibot: { follow: 'yes' } })).toBe(false);
  });
});

describe('withLetibotFollowKwargs', () => {
  it('puts the marker on the model kwargs so the completion body carries it', () => {
    const [agent] = withLetibotFollowKwargs([{ model_parameters: { model: 'session@host' } }]);
    expect(agent.model_parameters).toEqual({
      model: 'session@host',
      modelKwargs: { letibot: { follow: true } },
    });
  });

  it('keeps the kwargs the agent already had', () => {
    const [agent] = withLetibotFollowKwargs([
      { model_parameters: { modelKwargs: { verbosity: 'low' } } },
    ]);
    expect(agent.model_parameters).toEqual({
      modelKwargs: { verbosity: 'low', letibot: { follow: true } },
    });
  });

  it('leaves the incoming agents untouched: a follow marks one run, not the stored agent', () => {
    const modelKwargs = { verbosity: 'low' };
    const agent = { model_parameters: { modelKwargs } };
    withLetibotFollowKwargs([agent]);
    expect(agent).toEqual({ model_parameters: { modelKwargs: { verbosity: 'low' } } });
  });

  it('marks an agent that had no model parameters at all', () => {
    const [agent] = withLetibotFollowKwargs([{ model_parameters: undefined }]);
    expect(agent.model_parameters).toEqual({ modelKwargs: { letibot: { follow: true } } });
  });
});
