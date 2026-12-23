import React from 'react';
import { RecoilRoot } from 'recoil';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { parseLetibotSegments } from 'librechat-data-provider';
import type { LetibotToolContract } from 'librechat-data-provider';
import { LetibotToolRow } from '../LetibotMessage';
import '~/Providers/MessagePartsHostContext';

/**
 * The collapsed row is what a reader sees while a run goes by: the header line only, with the
 * panel under it closed. It must name the call — its tool, what it was aimed at, how it ended —
 * and not leave the reader a bare glyph.
 */

const fence = (tool: Record<string, unknown>) => ['```letibot-tool', JSON.stringify(tool), '```'];

function contract(tool: Record<string, unknown>): LetibotToolContract {
  const [segment] = parseLetibotSegments(fence(tool).join('\n'));
  if (segment == null || segment.type !== 'tool') {
    throw new Error('the fence did not parse as a tool row');
  }
  return segment.tool;
}

function renderRow(tool: LetibotToolContract) {
  return render(
    <RecoilRoot>
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <LetibotToolRow tool={tool} />
      </QueryClientProvider>
    </RecoilRoot>,
  );
}

const v1 = {
  version: 1,
  id: 'call_notes_1',
  name: 'notes',
  target: 'read shared-model-viewer-package',
  outcome: 'ok',
  summary: 'the package note',
  output: '# shared-model-viewer\n\n- gltf\n- stl\n',
};

const v2 = {
  ...v1,
  version: 2,
  args: { path: 'shared-model-viewer-package' },
  args_bytes: 40,
  args_truncated: false,
  output_bytes: 26,
  output_truncated: false,
};

describe('the letibot tool row header', () => {
  it.each([
    ['version 1', v1],
    ['version 2', v2],
    // head-api ships with the TUI and this image lags it, so a fence newer than the reader is the
    // normal case. A dropped fence took its label, its target and its result with it.
    ['version 3', { ...v2, version: 3, output_bytes: 26 }],
    ['version 9', { ...v2, version: 9, fresh_key: 'from a later bridge' }],
  ])('names the call on the collapsed row of a %s fence', (_name, tool) => {
    renderRow(contract(tool));
    const row = screen.getByTestId('tool-call');
    expect(row.textContent).toContain('Notes');
    expect(row.textContent).toContain('read shared-model-viewer-package');
    expect(row.textContent).toContain('ok');
  });

  it('keeps the header when the tool ends failed and the target is a path', () => {
    renderRow(contract({ ...v1, name: 'read_file', target: 'src/foo.ts', outcome: 'failed' }));
    const row = screen.getByTestId('tool-call');
    expect(row.textContent).toContain('src/foo.ts');
    expect(row.textContent).toContain('failed');
  });
});
