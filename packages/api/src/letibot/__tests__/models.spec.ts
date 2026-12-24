import { parseLetibotModels } from '../models';

describe('parseLetibotModels', () => {
  test('a retired door is dropped, a door that is down is kept and marked', () => {
    const parsed = parseLetibotModels({
      current: 'halo/deepseek-v4.1',
      models: [
        { id: 'halo/deepseek-v4.1', label: 'Halo', window: 1048576, hosting: 'self' },
        { id: 'darwin/strata', hosting: 'self', available: false },
        { id: 'qwen4/qwen4-32b', hosting: 'self', state: 'unreachable', provider: 'qwen4' },
        { id: 'glm/glm-4.5', hosting: 'cloud', retired: true },
        { id: 'glm/glm-4.6', hosting: 'cloud', state: 'retired' },
        { id: '', hosting: 'cloud' },
      ],
    });
    expect(parsed.models).toEqual([
      { id: 'halo/deepseek-v4.1', label: 'Halo', window: 1048576, hosting: 'self' },
      {
        id: 'darwin/strata',
        label: 'darwin/strata',
        window: null,
        hosting: 'self',
        available: false,
      },
      {
        id: 'qwen4/qwen4-32b',
        label: 'qwen4/qwen4-32b',
        window: null,
        hosting: 'self',
        provider: 'qwen4',
        available: false,
      },
    ]);
  });

  test('reads the listing head-api sends, a down label said once', () => {
    const parsed = parseLetibotModels({
      current: 'mia/ds-v4.1',
      models: [
        {
          id: 'local',
          label: 'local',
          window: null,
          hosting: 'self',
          available: true,
          current: false,
        },
        {
          id: 'glm/glm-5.4',
          label: 'glm/glm-5.4',
          window: 1000000,
          hosting: 'cloud',
          available: true,
          current: false,
        },
        {
          id: 'deepseek41/ds-flash',
          label: 'deepseek41/ds-flash (down)',
          window: 524000,
          hosting: 'self',
          available: false,
          current: false,
        },
      ],
    });
    expect(parsed.current).toBe('mia/ds-v4.1');
    expect(parsed.models).toEqual([
      { id: 'local', label: 'local', window: null, hosting: 'self' },
      { id: 'glm/glm-5.4', label: 'glm/glm-5.4', window: 1000000, hosting: 'cloud' },
      {
        id: 'deepseek41/ds-flash',
        label: 'deepseek41/ds-flash',
        window: 524000,
        hosting: 'self',
        available: false,
      },
    ]);
  });
});
