import React from 'react';
import { render, screen } from '@testing-library/react';
import { getRemarkPlugins, getRehypePlugins, getMarkdownComponents } from '../markdownConfig';
import { getLoadedRehypeModules, loadRehypeModules } from '../rehype';
import MarkdownBlocks from '../MarkdownBlocks';

beforeAll(() => loadRehypeModules());

jest.mock('~/components/Messages/Content/Proposal/ProposalCard', () => ({
  __esModule: true,
  default: ({ text, meta }: { text: string; meta?: string | null }) => (
    <div data-testid="proposal-mock" data-meta={meta ?? ''} data-text={text} />
  ),
}));

jest.mock('~/components/Messages/Content/CodeBlock', () => ({
  __esModule: true,
  default: ({ lang, blockIndex }: { lang: string; blockIndex?: number }) => (
    <div data-testid="code-block" data-lang={lang} data-block-index={String(blockIndex)} />
  ),
}));

const view = (content: string, streaming: boolean) => (
  <MarkdownBlocks
    content={content}
    streaming={streaming}
    remarkPlugins={getRemarkPlugins()}
    rehypePlugins={getRehypePlugins(getLoadedRehypeModules())}
    components={getMarkdownComponents()}
  />
);

describe.each([
  ['a finished', false],
  ['a streaming', true],
])('proposal fences in %s message', (_label, streaming) => {
  it('hands the fence body and its info string to the proposal card', () => {
    render(
      view(
        ['Here:', '', '```proposal kind=commit id=p1', 'Fix it', '', 'Body', '```'].join('\n'),
        streaming,
      ),
    );
    const card = screen.getByTestId('proposal-mock');
    expect(card).toHaveAttribute('data-meta', 'kind=commit id=p1');
    expect(card.getAttribute('data-text')).toBe('Fix it\n\nBody\n');
    expect(screen.queryByTestId('code-block')).not.toBeInTheDocument();
  });

  it('takes no code-block index from the code after it', () => {
    render(
      view(
        ['```proposal kind=text id=p1', 'x', '```', '', '```js', 'run()', '```'].join('\n'),
        streaming,
      ),
    );
    expect(screen.getByTestId('code-block')).toHaveAttribute('data-block-index', '0');
  });

  it('leaves a plain code block a code block', () => {
    render(view(['```text', 'kind=commit id=p1', '```'].join('\n'), streaming));
    expect(screen.queryByTestId('proposal-mock')).not.toBeInTheDocument();
    expect(screen.getByTestId('code-block')).toBeInTheDocument();
  });
});
