import type { LetibotModelOption } from 'librechat-data-provider';
import { pickerRows, providerOf, readRecentModels, rememberRecentModel } from '../modelPicker';
import type { PickerRow } from '../modelPicker';

const m = (
  id: string,
  hosting: 'self' | 'cloud',
  over: Partial<LetibotModelOption> = {},
): LetibotModelOption => ({ id, label: id.split('/').pop() ?? id, window: null, hosting, ...over });

const MODELS: LetibotModelOption[] = [
  m('halo/deepseek-v4.1', 'self', { label: 'Halo' }),
  m('deepseek41/deepseek-v4.1-flash', 'self'),
  m('deepseek41/deepseek-v4.1-pro', 'self'),
  m('darwin/strata', 'self'),
  m('darwin/qwen4', 'self'),
  m('qwen4/qwen4-32b', 'self', { available: false }),
  m('deepseek/deepseek-chat', 'cloud'),
  m('deepseek/deepseek-reasoner', 'cloud'),
  m('glm/glm-5.4', 'cloud'),
  m('glm/glm-4.6', 'cloud'),
  m('glm/glm-4.6', 'cloud'),
  m('glm/glm-4.6-copy', 'cloud', { label: 'glm-4.6' }),
  m('kimi/kimi-k2', 'cloud'),
];

/** The rows as a reader scans them. */
const read = (rows: PickerRow[]) =>
  rows.map((row) => {
    if (row.kind === 'heading') {
      return `# ${row.section}`;
    }
    if (row.kind === 'group') {
      return `> ${row.name} (${row.count})${row.expanded ? ' open' : ''}`;
    }
    return `${row.nested ? '  ' : ''}${row.model.id}${row.current ? ' *' : ''}`;
  });

test('the default view: current and recent, self-hosted doors that answer, one row per cloud provider', () => {
  const rows = pickerRows({
    models: MODELS,
    current: 'halo/deepseek-v4.1',
    recent: ['glm/glm-5.4', 'gone/model', 'halo/deepseek-v4.1'],
    query: '',
    expanded: new Set(),
  });
  expect(read(rows)).toEqual([
    '# recent',
    'halo/deepseek-v4.1 *',
    'glm/glm-5.4',
    '# self',
    '> deepseek41 (2)',
    '> darwin (2)',
    '# cloud',
    '> deepseek (2)',
    '> glm (1)',
    'kimi/kimi-k2',
  ]);
});

test('a provider opens to its models, and a duplicate door is listed once', () => {
  const rows = pickerRows({
    models: MODELS,
    current: 'halo/deepseek-v4.1',
    recent: [],
    query: '',
    expanded: new Set(['cloud:glm']),
  });
  const text = read(rows);
  expect(text).toContain('> glm (2) open');
  expect(text.filter((row) => row.includes('glm-4.6'))).toEqual(['  glm/glm-4.6']);
  /* A door that is down waits for the search, which marks it. */
  expect(text.some((row) => row.includes('qwen4-32b'))).toBe(false);
  const searched = pickerRows({
    models: MODELS,
    current: '',
    recent: [],
    query: 'qwen4-32b',
    expanded: new Set(),
  });
  expect(searched.find((row) => row.kind === 'model')).toMatchObject({
    model: { id: 'qwen4/qwen4-32b', available: false },
  });
});

test('a query searches every door by id, label and provider, under the group headings', () => {
  const rows = pickerRows({
    models: MODELS,
    current: 'halo/deepseek-v4.1',
    recent: [],
    query: 'deepseek',
    expanded: new Set(),
  });
  expect(read(rows)).toEqual([
    '# self',
    'halo/deepseek-v4.1 *',
    'deepseek41/deepseek-v4.1-flash',
    'deepseek41/deepseek-v4.1-pro',
    '# cloud',
    'deepseek/deepseek-chat',
    'deepseek/deepseek-reasoner',
  ]);
  expect(
    read(
      pickerRows({ models: MODELS, current: '', recent: [], expanded: new Set(), query: 'halo' }),
    ),
  ).toEqual(['# self', 'halo/deepseek-v4.1']);
});

test('a current door the list does not name is still shown as current', () => {
  const rows = pickerRows({
    models: [],
    current: 'old/door',
    recent: [],
    query: '',
    expanded: new Set(),
  });
  expect(read(rows)).toEqual(['# recent', 'old/door *']);
});

test('providerOf reads head-api first, then the id prefix', () => {
  expect(providerOf(m('glm/glm-5.4', 'cloud'))).toBe('glm');
  expect(providerOf(m('local', 'self'))).toBe('local');
  expect(providerOf(m('x/y', 'self', { provider: 'halo' }))).toBe('halo');
});

test('recent picks are kept newest first, once each', () => {
  localStorage.clear();
  rememberRecentModel('a');
  rememberRecentModel('b');
  rememberRecentModel('a');
  expect(readRecentModels()).toEqual(['a', 'b']);
});
