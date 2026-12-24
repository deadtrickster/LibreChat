import {
  firstSentence,
  plainThoughtText,
  plural,
  toolFamilyOf,
  toolGroupPhrase,
  toolRowPhrase,
} from '../toolPhrases';

describe('toolFamilyOf', () => {
  it('names each family from the tool id, the MCP half stripped', () => {
    expect(toolFamilyOf('web_search')).toBe('search');
    expect(toolFamilyOf('brave_web_search')).toBe('search');
    expect(toolFamilyOf('search_mcp_brave')).toBe('search');
    expect(toolFamilyOf('search_mcp_Google_mcp_Workspace')).toBe('search');
    expect(toolFamilyOf('web_fetch')).toBe('fetch');
    expect(toolFamilyOf('read_file')).toBe('read');
    expect(toolFamilyOf('file_search')).toBe('read');
    expect(toolFamilyOf('read')).toBe('read');
    expect(toolFamilyOf('edit_file')).toBe('edit');
    expect(toolFamilyOf('write_file')).toBe('write');
    expect(toolFamilyOf('create_file')).toBe('write');
    expect(toolFamilyOf('bash_tool')).toBe('run');
    expect(toolFamilyOf('execute_code')).toBe('run');
    expect(toolFamilyOf('todo')).toBe('todo');
    expect(toolFamilyOf('subagent')).toBe('subagent');
  });

  it('leaves a tool no family covers to the fallback, however its name starts', () => {
    expect(toolFamilyOf('render_scad_mcp_cad')).toBe('unknown');
    expect(toolFamilyOf('generate_image_mcp_imagegen')).toBe('unknown');
    expect(toolFamilyOf('some_custom_tool')).toBe('unknown');
    // A keyword match would call these a page read, the web, a file and a command.
    expect(toolFamilyOf('fetch_image')).toBe('unknown');
    expect(toolFamilyOf('search_code_mcp_github')).toBe('unknown');
    expect(toolFamilyOf('read_notes_mcp_cad')).toBe('unknown');
    expect(toolFamilyOf('check_background_task')).toBe('unknown');
  });
});

describe('toolRowPhrase', () => {
  it('names a search and what was searched for', () => {
    expect(toolRowPhrase({ name: 'web_search', args: { query: 'CRS520 router' } })).toBe(
      'Searched the web for "CRS520 router"',
    );
    expect(toolRowPhrase({ name: 'web_search', args: { query: 'DGX' }, running: true })).toBe(
      'Searching the web for "DGX"…',
    );
    expect(toolRowPhrase({ name: 'web_search', args: '{"query":"DGX"}' })).toBe(
      'Searched the web for "DGX"',
    );
    expect(toolRowPhrase({ name: 'web_search' })).toBe('Searched the web');
  });

  it('reads the page it fetched with its title, else the host and path', () => {
    expect(
      toolRowPhrase({
        name: 'web_fetch',
        args: { url: 'https://help.mikrotik.com/docs/display/RouterOS' },
        title: 'RouterOS release notes',
      }),
    ).toBe('Read help.mikrotik.com/docs/display/RouterOS - RouterOS release notes');
    expect(toolRowPhrase({ name: 'web_fetch', args: { url: 'https://www.example.com/' } })).toBe(
      'Read example.com',
    );
    expect(
      toolRowPhrase({ name: 'web_fetch', args: { url: 'https://example.com' }, running: true }),
    ).toBe('Reading example.com…');
    expect(
      toolRowPhrase({
        name: 'web_fetch',
        args: { url: 'https://example.com' },
        outcome: 'failed',
        output: '403 Forbidden',
      }),
    ).toBe("Couldn't read example.com - 403 Forbidden");
  });

  it('names the file read, edited and written, with an edit’s counts', () => {
    expect(toolRowPhrase({ name: 'read_file', args: { path: 'crates/tui/src/app.rs' } })).toBe(
      'Read crates/tui/src/app.rs',
    );
    expect(
      toolRowPhrase({
        name: 'edit_file',
        args: { path: 'crates/tui/src/app.rs' },
        edits: [{ path: 'crates/tui/src/app.rs', added: 12, removed: 3 }],
      }),
    ).toBe('Edited crates/tui/src/app.rs (+12 -3)');
    expect(
      toolRowPhrase({
        name: 'edit_file',
        args: { path: 'a.rs' },
        edits: [{ path: 'a.rs', added: 4, removed: 0 }],
      }),
    ).toBe('Edited a.rs (+4 -0)');
    expect(toolRowPhrase({ name: 'write_file', args: { path: 'notes.md' } })).toBe(
      'Wrote notes.md',
    );
    expect(
      toolRowPhrase({ name: 'read_file', args: { path: 'secret.env' }, outcome: 'denied' }),
    ).toBe("Couldn't read secret.env - permission denied");
  });

  it('quotes the command it ran and what it printed', () => {
    expect(
      toolRowPhrase({
        name: 'bash_tool',
        args: { command: 'cargo test -p letibot-tui' },
        output: '2312 passed\n12 ignored\n',
      }),
    ).toBe('Ran cargo test -p letibot-tui - 2312 passed');
    expect(toolRowPhrase({ name: 'bash_tool', args: { command: 'ls' }, running: true })).toBe(
      'Running ls…',
    );
    expect(toolRowPhrase({ name: 'bash_tool', args: { command: 'ls' }, outcome: 'failed' })).toBe(
      "Couldn't run ls",
    );
    expect(
      toolRowPhrase({
        name: 'bash_tool',
        args: { command: 'make' },
        outcome: 'timeout',
      }),
    ).toBe("Couldn't run make - timed out");
  });

  it('reads the todo list and a subagent by name', () => {
    expect(toolRowPhrase({ name: 'todo' })).toBe('Updated the todo list');
    expect(toolRowPhrase({ name: 'todo', running: true })).toBe('Updating the todo list…');
    expect(toolRowPhrase({ name: 'subagent', args: { name: 'explore' } })).toBe('Ran explore');
  });

  it('falls back to the tool’s title, never a raw id', () => {
    expect(
      toolRowPhrase({
        name: 'render_scad_mcp_cad',
        displayTitle: 'Render CAD model',
        args: { name: 'e2e-cube' },
      }),
    ).toBe('Used Render CAD model');
    expect(
      toolRowPhrase({
        name: 'render_scad_mcp_cad',
        displayTitle: 'Render CAD model',
        running: true,
      }),
    ).toBe('Using Render CAD model…');
    expect(
      toolRowPhrase({
        name: 'render_scad_mcp_cad',
        displayTitle: 'Render CAD model',
        outcome: 'failed',
        output: 'bad source',
      }),
    ).toBe("Couldn't use Render CAD model - bad source");
    // No title given: the humanized name, still no raw id.
    expect(toolRowPhrase({ name: 'render_scad_mcp_cad' })).toBe('Used Render Scad');
  });

  it('uses a model-made phrase verbatim where no template covers the tool', () => {
    expect(
      toolRowPhrase({
        name: 'render_scad_mcp_cad',
        displayTitle: 'Render CAD model',
        modelPhrase: { done: 'Rendered a 20 mm cube', running: 'Rendering a 20 mm cube' },
      }),
    ).toBe('Rendered a 20 mm cube');
    expect(
      toolRowPhrase({
        name: 'render_scad_mcp_cad',
        displayTitle: 'Render CAD model',
        running: true,
        modelPhrase: { done: 'Rendered a 20 mm cube', running: 'Rendering a 20 mm cube' },
      }),
    ).toBe('Rendering a 20 mm cube…');
    // A phrase for a shape the template does cover never replaces the template.
    expect(
      toolRowPhrase({
        name: 'read_file',
        args: { path: 'a.rs' },
        modelPhrase: { done: 'Looked at a file' },
      }),
    ).toBe('Read a.rs');
    // A failed call keeps the fallback's own words.
    expect(
      toolRowPhrase({
        name: 'render_scad_mcp_cad',
        displayTitle: 'Render CAD model',
        outcome: 'failed',
        modelPhrase: { done: 'Rendered a cube' },
      }),
    ).toBe("Couldn't use Render CAD model");
  });

  it('says a stopped call was cancelled rather than finishing it', () => {
    expect(toolRowPhrase({ name: 'bash_tool', displayTitle: 'Code', cancelled: true })).toBe(
      'Cancelled Code',
    );
  });
});

describe('plural', () => {
  it('picks the form the count asks for', () => {
    expect(plural(1, 'page')).toBe('1 page');
    expect(plural(2, 'page')).toBe('2 pages');
    expect(plural(0, 'page')).toBe('0 pages');
    expect(plural(3, 'child', 'children')).toBe('3 children');
  });
});

describe('toolGroupPhrase', () => {
  it('says a run as one sentence, counted per kind, in the order the kinds were used', () => {
    const searches = Array.from({ length: 6 }, () => ({ name: 'web_search' }));
    expect(toolGroupPhrase([...searches, { name: 'web_fetch' }])).toBe(
      'Searched the web 6 times and read 1 page',
    );
    expect(
      toolGroupPhrase([
        { name: 'read_file' },
        { name: 'read_file' },
        { name: 'read_file' },
        { name: 'edit_file' },
        { name: 'edit_file' },
        { name: 'bash_tool' },
      ]),
    ).toBe('Read 3 files, edited 2 files, and ran 1 command');
  });

  it('reads one call of each kind in the singular, and one search as “once”', () => {
    expect(toolGroupPhrase([{ name: 'web_search' }])).toBe('Searched the web once');
    expect(toolGroupPhrase([{ name: 'read_file' }])).toBe('Read 1 file');
    expect(toolGroupPhrase([{ name: 'render_scad_mcp_cad' }])).toBe('Used 1 tool');
    expect(
      toolGroupPhrase([{ name: 'render_scad_mcp_cad' }, { name: 'generate_image_mcp_imagegen' }]),
    ).toBe('Used 2 tools');
  });

  it('joins three kinds with commas and a final and', () => {
    expect(toolGroupPhrase([{ name: 'todo' }, { name: 'subagent' }, { name: 'write_file' }])).toBe(
      'Updated the todo list, ran 1 agent, and wrote 1 file',
    );
  });

  it('says nothing for no calls', () => {
    expect(toolGroupPhrase([])).toBe('');
  });
});

describe('plainThoughtText', () => {
  it('keeps the words of markdown and drops its marks', () => {
    expect(plainThoughtText('## Plan')).toBe('Plan');
    expect(plainThoughtText('- read the **request** in full')).toBe('read the request in full');
    expect(plainThoughtText('1. Check the `table` and the [spec](https://example.test/s).')).toBe(
      'Check the table and the spec.',
    );
    expect(plainThoughtText('> quoted *word* here')).toBe('quoted word here');
    expect(plainThoughtText('![chart](a.png) shows ~~old~~ data')).toBe('chart shows old data');
  });

  it('keeps the words of a link the stream has not closed', () => {
    expect(plainThoughtText('a [link](https://example.')).toBe('a link');
    expect(plainThoughtText('see [the sp')).toBe('see the sp');
  });

  it('leaves identifiers with underscores and plain arithmetic alone', () => {
    expect(plainThoughtText('compare option_a with option_b')).toBe(
      'compare option_a with option_b',
    );
    expect(plainThoughtText('2 * 3 = 6')).toBe('2 * 3 = 6');
  });
});

describe('firstSentence', () => {
  it('takes the first sentence of a reasoning block, flattened', () => {
    expect(
      firstSentence('The gate is red.\nNext I read the log to see which test failed. Then fix.'),
    ).toBe('The gate is red.');
    expect(firstSentence('no punctuation at all, just one long line of reasoning about it')).toBe(
      'no punctuation at all, just one long line of reasoning about it',
    );
    expect(firstSentence('   ')).toBe('');
  });

  it('drops the markup a preview line cannot show', () => {
    expect(firstSentence('I want `brave` results, **not** news. Then more.')).toBe(
      'I want brave results, not news.',
    );
  });

  it('takes a heading line as the thought’s name', () => {
    expect(firstSentence('**Planning the search**\n\nI want results. Then more.')).toBe(
      'Planning the search',
    );
    expect(firstSentence('## Next step\nRead the page.')).toBe('Next step');
  });

  it('keeps a long first sentence within the row’s budget', () => {
    const long = `${'word '.repeat(40)}end.`;
    expect(firstSentence(long).length).toBeLessThanOrEqual(120);
    expect(firstSentence(long).endsWith('…')).toBe(true);
  });
});
