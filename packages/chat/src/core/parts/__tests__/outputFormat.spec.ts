import { toolOutputFormat } from '../output';

/** The args a letibot tool row hands the panel: its intent and the contract's target. */
const row = (target: string, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ intent: 'Read: the note · ok', target, ...extra });

describe('toolOutputFormat', () => {
  it('renders a note document as markdown whatever the note is named', () => {
    expect(
      toolOutputFormat({ name: 'notes', input: row('read shared-model-viewer-package') }),
    ).toBe('markdown');
    expect(toolOutputFormat({ name: 'notes', input: null })).toBe('markdown');
  });

  it('renders a read whose target names a markdown file as markdown', () => {
    expect(toolOutputFormat({ name: 'read', input: row('read notes.md') })).toBe('markdown');
    expect(toolOutputFormat({ name: 'read', input: row('docs/README.markdown') })).toBe('markdown');
    expect(
      toolOutputFormat({ name: 'read', input: JSON.stringify({ path: 'pages/about.mdx' }) }),
    ).toBe('markdown');
    expect(
      toolOutputFormat({ name: 'read_file', input: JSON.stringify({ file_path: '/a/b.MD' }) }),
    ).toBe('markdown');
  });

  it('accepts the action and a line range around the path a read names', () => {
    expect(toolOutputFormat({ name: 'read', input: row('read "my notes.md"') })).toBe('markdown');
    expect(toolOutputFormat({ name: 'read', input: row('notes.md:120') })).toBe('markdown');
    expect(toolOutputFormat({ name: 'read', input: row('notes.md (412 lines)') })).toBe('plain');
  });

  it('keeps a read of any other kind of file verbatim', () => {
    expect(toolOutputFormat({ name: 'read', input: row('notes.txt') })).toBe('plain');
    expect(toolOutputFormat({ name: 'read', input: row('build/manifest.json') })).toBe('plain');
    expect(toolOutputFormat({ name: 'read', input: row('src/app.md.ts') })).toBe('plain');
    expect(toolOutputFormat({ name: 'read', input: row('shared-model-viewer-package') })).toBe(
      'plain',
    );
  });

  it('keeps an edit, a shell call or a search verbatim even when it names a markdown file', () => {
    expect(toolOutputFormat({ name: 'edit', input: row('notes.md') })).toBe('plain');
    expect(toolOutputFormat({ name: 'write_file', input: row('docs/README.md') })).toBe('plain');
    expect(toolOutputFormat({ name: 'bash', input: JSON.stringify({ command: 'cat a.md' }) })).toBe(
      'plain',
    );
    expect(toolOutputFormat({ name: 'grep', input: row('notes.md') })).toBe('plain');
  });

  it('renders markdown when the call declares a markdown content type', () => {
    expect(
      toolOutputFormat({
        name: 'read',
        input: JSON.stringify({ path: 'CHANGELOG', content_type: 'text/markdown; charset=utf-8' }),
      }),
    ).toBe('markdown');
    expect(
      toolOutputFormat({
        name: 'web_fetch',
        input: JSON.stringify({ url: 'https://example.test/x', mimeType: 'text/x-markdown' }),
      }),
    ).toBe('markdown');
    expect(
      toolOutputFormat({
        name: 'read',
        input: JSON.stringify({ path: 'a.txt', mime: 'text/plain' }),
      }),
    ).toBe('plain');
  });

  it('reads a native tool id through its MCP delimiter and rejects a bare output guess', () => {
    expect(toolOutputFormat({ name: 'read_file_mcp_filesystem', input: row('notes.md') })).toBe(
      'markdown',
    );
    /** Markdown-looking bytes decide nothing: a shell call that prints headings stays verbatim. */
    expect(
      toolOutputFormat({ name: 'bash', input: JSON.stringify({ command: 'head README.md' }) }),
    ).toBe('plain');
  });

  it('does not fall over on arguments that are not a JSON object', () => {
    expect(toolOutputFormat({ name: 'read', input: 'not json at all' })).toBe('plain');
    expect(toolOutputFormat({ name: 'read', input: '[1,2,3]' })).toBe('plain');
    expect(toolOutputFormat({ name: 'read', input: '' })).toBe('plain');
  });
});
