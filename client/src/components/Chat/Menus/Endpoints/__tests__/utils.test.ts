import type { useLocalize } from '~/hooks';
import type { Endpoint } from '~/common';
import { filterItems, getDisplayValue } from '../utils';

const localize = ((key: string) => key) as ReturnType<typeof useLocalize>;

const agentsEndpoint: Endpoint = {
  value: 'agents',
  label: 'My Agents',
  hasModels: true,
  icon: null,
  showMarketplace: true,
  searchAliases: ['agent marketplace', 'marketplace'],
};

const disabledAgentsEndpoint: Endpoint = {
  value: 'agents',
  label: 'My Agents',
  hasModels: false,
  icon: null,
};

describe('model selector utilities', () => {
  it('matches endpoint search aliases', () => {
    const results = filterItems([agentsEndpoint], 'marketplace', undefined, undefined);
    expect(results).toEqual([agentsEndpoint]);
  });

  it('matches localized Marketplace labels', () => {
    const localizeWithMarketplace = ((key: string) => {
      if (key === 'com_agents_marketplace') {
        return 'Tienda de Agentes';
      }
      if (key === 'com_ui_marketplace') {
        return 'Tienda';
      }
      return key;
    }) as ReturnType<typeof useLocalize>;

    const results = filterItems(
      [agentsEndpoint],
      'tienda',
      undefined,
      undefined,
      localizeWithMarketplace,
    );
    expect(results).toEqual([agentsEndpoint]);
  });

  it('does not match agents when there are no selectable agent options', () => {
    const results = filterItems([disabledAgentsEndpoint], 'my agents', undefined, undefined);
    expect(results).toEqual([]);
  });
});

describe('getDisplayValue', () => {
  it('shows the model of a conversation whose endpoint is not in the selector list', () => {
    expect(
      getDisplayValue({
        localize,
        mappedEndpoints: [],
        modelSpecs: [],
        selectedValues: { endpoint: 'Custom', model: 'session-new@box-a', modelSpec: '' },
      }),
    ).toBe('session-new@box-a');
  });

  it('shows the model of a conversation the endpoint model list does not offer', () => {
    const endpoint: Endpoint = {
      value: 'Custom',
      label: 'Custom',
      hasModels: true,
      models: [{ name: 'session-old@box-a' }],
      icon: null,
    };

    expect(
      getDisplayValue({
        localize,
        mappedEndpoints: [endpoint],
        modelSpecs: [],
        selectedValues: { endpoint: 'Custom', model: 'session-new@box-a', modelSpec: '' },
      }),
    ).toBe('session-new@box-a');
  });

  it('shows the model of a conversation whose endpoint the selector has not resolved yet', () => {
    expect(
      getDisplayValue({
        localize,
        mappedEndpoints: [],
        modelSpecs: [],
        selectedValues: { endpoint: '', model: 'session-new@box-a', modelSpec: '' },
      }),
    ).toBe('session-new@box-a');
  });

  it('shows the model of a conversation whose spec the selector list no longer carries', () => {
    expect(
      getDisplayValue({
        localize,
        mappedEndpoints: [],
        modelSpecs: [],
        selectedValues: { endpoint: 'Custom', model: 'session-new@box-a', modelSpec: 'gone' },
      }),
    ).toBe('session-new@box-a');
  });

  it('asks for a model only when the conversation has none', () => {
    expect(
      getDisplayValue({
        localize,
        mappedEndpoints: [],
        modelSpecs: [],
        selectedValues: { endpoint: 'Custom', model: '', modelSpec: '' },
      }),
    ).toBe('com_ui_select_model');
  });

  it('names the agent of a URL agent_id the selector list does not carry', () => {
    expect(
      getDisplayValue({
        localize,
        mappedEndpoints: [],
        modelSpecs: [],
        agentsMap: {
          agent_cad: { id: 'agent_cad', name: 'CAD designer' },
        } as unknown as Parameters<typeof getDisplayValue>[0]['agentsMap'],
        selectedValues: { endpoint: 'agents', model: 'agent_cad', modelSpec: '' },
      }),
    ).toBe('CAD designer');
  });
});

describe('letibot project handles in search', () => {
  const letibot: Endpoint = {
    value: 'letibot',
    label: 'letibot',
    hasModels: true,
    icon: null,
    models: [{ name: 'sweep@box1' }, { name: 'notes@box2' }],
  };
  const projects = { endpoint: 'letibot', byModel: { 'sweep@box1': 'stroppy' } };

  it('finds a session model by its project name', () => {
    expect(filterItems([letibot], 'stroppy/', undefined, undefined, localize, projects)).toEqual([
      letibot,
    ]);
    expect(filterItems([letibot], 'stroppy/', undefined, undefined, localize)).toEqual([]);
  });

  it('still finds a model by its own id', () => {
    expect(filterItems([letibot], 'notes@box2', undefined, undefined, localize, projects)).toEqual([
      letibot,
    ]);
  });
});
