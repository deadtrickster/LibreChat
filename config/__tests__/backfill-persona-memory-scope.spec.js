jest.mock('dotenv', () => ({ config: jest.fn() }));
jest.mock('module-alias', () => jest.fn());
jest.mock('~/server/services/PersonaMemory', () => ({
  isEnabled: jest.fn(() => true),
  backfillScope: jest.fn(async () => ({ facts: { updated: 3 }, messages: { updated: 1 } })),
}));
jest.mock('../helpers', () => ({ askQuestion: jest.fn() }));

const colors = ['purple', 'yellow', 'green', 'red'];
const quiet = {};
let exit;

beforeAll(() => {
  colors.forEach((color) => {
    quiet[color] = console[color];
    console[color] = jest.fn();
  });
  exit = jest.spyOn(process, 'exit').mockImplementation(() => undefined);
});

afterAll(() => {
  colors.forEach((color) => {
    console[color] = quiet[color];
  });
  exit.mockRestore();
});

/** Runs the script once with `argv`; the mocks it used come back with the result. */
async function run(argv, { answer = 'y', enabled = true } = {}) {
  jest.resetModules();
  exit.mockClear();
  const memory = require('~/server/services/PersonaMemory');
  const helpers = require('../helpers');
  memory.isEnabled.mockReturnValue(enabled);
  helpers.askQuestion.mockResolvedValue(answer);
  process.argv = ['node', 'backfill-persona-memory-scope.js', ...argv];
  require('../backfill-persona-memory-scope.js');
  await new Promise((resolve) => setImmediate(resolve));
  return { memory, helpers };
}

describe('backfill-persona-memory-scope script', () => {
  test('a plain run is a dry run: counts only, no question, nothing written', async () => {
    const { memory, helpers } = await run([]);
    expect(memory.backfillScope.mock.calls).toEqual([[{ dryRun: true, personaId: null }]]);
    expect(helpers.askQuestion).not.toHaveBeenCalled();
    expect(exit.mock.calls).toEqual([[0]]);
  });

  test('--apply with --persona asks first, then writes for that persona', async () => {
    const { memory, helpers } = await run(['--persona', 'p1', '--apply']);
    expect(memory.backfillScope.mock.calls).toEqual([
      [{ dryRun: true, personaId: 'p1' }],
      [{ dryRun: false, personaId: 'p1' }],
    ]);
    expect(helpers.askQuestion).toHaveBeenCalledTimes(1);
    expect(exit.mock.calls).toEqual([[0]]);
  });

  test('a declined confirmation writes nothing', async () => {
    const { memory } = await run(['--apply'], { answer: 'n' });
    expect(memory.backfillScope.mock.calls).toEqual([[{ dryRun: true, personaId: null }]]);
    expect(exit.mock.calls).toEqual([[0]]);
  });

  test('--persona without an id exits 1 before touching the graph', async () => {
    const { memory } = await run(['--persona']);
    expect(memory.backfillScope).not.toHaveBeenCalled();
    expect(exit.mock.calls).toEqual([[1]]);
  });

  test('with the graph off it exits 1 before touching it', async () => {
    const { memory } = await run(['--apply'], { enabled: false });
    expect(memory.backfillScope).not.toHaveBeenCalled();
    expect(exit.mock.calls).toEqual([[1]]);
  });
});
