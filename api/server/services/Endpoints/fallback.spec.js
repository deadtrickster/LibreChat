const { resolveFallbackModel } = require('./fallback');

const appConfig = {
  modelSpecs: {
    list: [
      { name: 'gpt-4o', label: 'GPT-4o', preset: { endpoint: 'openAI', model: 'gpt-4o' } },
      {
        name: 'local-fallback',
        label: 'Workstation',
        preset: { endpoint: 'Healthy', model: 'healthy-chat', spec: 'local-fallback' },
      },
    ],
  },
};

describe('the configured fallback model', () => {
  it('has no fallback when the key is unset', () => {
    expect(resolveFallbackModel({})).toBeNull();
    expect(resolveFallbackModel(appConfig)).toBeNull();
    expect(resolveFallbackModel({ letibot: {} })).toBeNull();
  });

  /** The key names a model spec, the same name the picker shows. */
  it('resolves a deployment model spec by name', () => {
    expect(
      resolveFallbackModel({
        ...appConfig,
        letibot: { fallbackModelSpec: 'local-fallback' },
      }),
    ).toEqual({
      endpoint: 'Healthy',
      endpointType: null,
      model: 'healthy-chat',
      spec: 'local-fallback',
      label: 'Workstation',
    });
  });

  it('resolves an endpoint and model written out', () => {
    expect(
      resolveFallbackModel({ letibot: { fallbackModelSpec: 'Healthy::healthy-chat' } }),
    ).toEqual({
      endpoint: 'Healthy',
      endpointType: null,
      model: 'healthy-chat',
      label: 'healthy-chat',
    });
  });

  /** The conversation's own `endpointType`: a custom endpoint's fallback carries `custom`. */
  it('names a custom endpoint as the conversation does', () => {
    const config = {
      letibot: { fallbackModelSpec: 'Broke::broke-401' },
      endpoints: { custom: [{ name: 'Broke' }, { name: 'Mock' }] },
    };
    expect(resolveFallbackModel(config)).toMatchObject({
      endpoint: 'Broke',
      endpointType: 'custom',
      model: 'broke-401',
    });
  });

  it('names the model of a spec that carries no label', () => {
    const config = {
      letibot: { fallbackModelSpec: 'plain' },
      modelSpecs: { list: [{ name: 'plain', preset: { endpoint: 'Local', model: 'llama' } }] },
    };
    expect(resolveFallbackModel(config)).toEqual({
      endpoint: 'Local',
      endpointType: null,
      model: 'llama',
      spec: 'plain',
      label: 'plain',
    });
  });

  /** A key that names nothing is a typo, not a selection: the chat offers no switch. */
  it.each(['nowhere', 'Healthy', '::healthy-chat', 'Healthy::'])(
    'resolves nothing from %s',
    (spec) => {
      expect(resolveFallbackModel({ letibot: { fallbackModelSpec: spec } })).toBeNull();
    },
  );
});
