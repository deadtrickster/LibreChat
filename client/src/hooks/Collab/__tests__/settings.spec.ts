import type { TCollabSelection } from 'librechat-data-provider';
import { selectionIdentity, settingsFields, settingsPatchOf } from '../settings';

const selection = (fields: Partial<TCollabSelection>): TCollabSelection =>
  fields as TCollabSelection;

const custom = selection({
  endpoint: 'Broke',
  endpointType: 'custom',
  model: 'broke-402',
  modelLabel: 'broke-402',
});

describe('settingsPatchOf', () => {
  it('a change of model is sent with the name the picker showed', () => {
    expect(
      settingsPatchOf(selection({ endpoint: 'agents', model: 'model-a' }), {
        endpoint: 'agents',
        model: 'model-b',
        modelLabel: 'Model B',
      }),
    ).toEqual({ model: 'model-b', modelLabel: 'Model B', modelName: 'Model B' });
  });

  it("a saved turn's bookkeeping agent id is sent back by nobody", () => {
    expect(settingsPatchOf(custom, { ...custom, agent_id: 'Broke__broke-402___Broke' })).toBeNull();
    expect(settingsPatchOf(custom, { ...custom, assistant_id: null })).toBeNull();
  });

  it('an agent is the model on the agents endpoint, so its id is a switch', () => {
    expect(
      settingsPatchOf(selection({ endpoint: 'agents', agent_id: 'agent_mock' }), {
        endpoint: 'agents',
        agent_id: 'agent_broke',
      }),
    ).toEqual({ agent_id: 'agent_broke' });
  });

  it('carries what was asked beside a bookkeeping change, with no model name on it', () => {
    expect(
      settingsPatchOf(
        custom,
        { ...custom, agent_id: 'Broke__broke-402___Broke' },
        { replies: 'always' },
      ),
    ).toEqual({ agent_id: 'Broke__broke-402___Broke', replies: 'always' });
  });

  it('a field that names no model is sent without a model name', () => {
    expect(settingsPatchOf(custom, { ...custom, iconURL: 'https://example.test/a.png' })).toEqual({
      iconURL: 'https://example.test/a.png',
    });
  });

  it('nothing changed is nothing to send', () => {
    expect(settingsPatchOf(custom, { ...custom })).toBeNull();
  });
});

describe('settingsFields', () => {
  it('names every selection field, so a field the chat dropped is cleared on the page', () => {
    expect(
      settingsFields({ replies: 'mentions', selection: { endpoint: 'agents', model: 'model-a' } }),
    ).toEqual({
      collabReplies: 'mentions',
      endpoint: 'agents',
      endpointType: undefined,
      model: 'model-a',
      modelLabel: undefined,
      agent_id: undefined,
      assistant_id: undefined,
      spec: undefined,
      iconURL: undefined,
      promptPrefix: undefined,
    });
  });

  it('an answer with no selection names no model, so the page keeps its own', () => {
    /* The invite's default-reply answer is built this way. Spreading an empty selection would
     * clear the endpoint, and the composer renders its text box only when there is one.
     */
    expect(settingsFields({ replies: 'mentions', selection: {} })).toEqual({
      collabReplies: 'mentions',
    });
  });
});

describe('selectionIdentity', () => {
  it('follows the server: an agent by id, anything else by endpoint and model', () => {
    expect(selectionIdentity(selection({ endpoint: 'agents', agent_id: 'agent_a' }))).toBe(
      'agent:agent_a',
    );
    expect(selectionIdentity(custom)).toBe('custom:Broke:broke-402');
    expect(
      selectionIdentity(
        selection({ endpoint: 'assistants', assistant_id: 'asst_a', model: 'gpt-4o' }),
      ),
    ).toBe('assistant:asst_a:gpt-4o');
    expect(selectionIdentity(null)).toBe('::');
  });

  it('ignores the ids a saved turn rewrites where they name no model', () => {
    const before = selection({ endpoint: 'agents', agent_id: 'agent_stale' });
    const after = selection({ ...custom, agent_id: 'Broke__broke-402___Broke' });
    expect(selectionIdentity(before)).not.toBe(selectionIdentity(after));
    expect(selectionIdentity(after)).toBe(selectionIdentity(custom));
    expect(selectionIdentity({ ...after, agent_id: null })).toBe(selectionIdentity(custom));
  });

  it('a spec that is not the model name is a variant of it', () => {
    const fast = selection({ endpoint: 'openai', model: 'gpt-4o-mini', spec: 'fast' });
    expect(selectionIdentity(fast)).toBe('openai:openai:gpt-4o-mini:fast');
    expect(selectionIdentity({ ...fast, spec: 'gpt-4o-mini' })).toBe('openai:openai:gpt-4o-mini');
  });
});
