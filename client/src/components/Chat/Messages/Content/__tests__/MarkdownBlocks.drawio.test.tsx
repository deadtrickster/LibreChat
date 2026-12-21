import React from 'react';
import { render, screen } from '@testing-library/react';
import { getRemarkPlugins, getRehypePlugins, getMarkdownComponents } from '../markdownConfig';
import { getLoadedRehypeModules, loadRehypeModules } from '../rehype';
import MarkdownBlocks from '../MarkdownBlocks';

/** KaTeX and highlight.js load on first need in the app; load them up front here. */
beforeAll(() => loadRehypeModules());

jest.mock('~/components/Messages/Content/Drawio', () => {
  const ReactActual = jest.requireActual<typeof import('react')>('react');
  return {
    __esModule: true,
    default: ({ xml }: { xml: string }) =>
      ReactActual.createElement('div', { 'data-testid': 'drawio-card-mock', 'data-xml': xml }),
  };
});

jest.mock('~/components/Messages/Content/Mermaid', () => ({
  __esModule: true,
  default: ({ children }: { children: string }) => <div data-testid="mermaid">{children}</div>,
  MermaidErrorBoundary: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

jest.mock('~/components/Messages/Content/CodeBlock', () => ({
  __esModule: true,
  default: ({ lang, blockIndex }: { lang: string; blockIndex?: number }) => (
    <div data-testid="code-block" data-lang={lang} data-block-index={String(blockIndex)} />
  ),
}));

const MXFILE = '<mxfile><diagram id="d1"><mxGraphModel><root /></mxGraphModel></diagram></mxfile>';

const view = (content: string, streaming: boolean) => (
  <MarkdownBlocks
    content={content}
    streaming={streaming}
    remarkPlugins={getRemarkPlugins()}
    rehypePlugins={getRehypePlugins(getLoadedRehypeModules())}
    components={getMarkdownComponents()}
  />
);

describe('draw.io fences in a message', () => {
  describe.each([
    ['a finished', false],
    ['a streaming', true],
  ])('in %s message', (_label, streaming) => {
    it('renders a ```drawio fence as a diagram, not as code', () => {
      render(view(['```drawio', MXFILE, '```'].join('\n'), streaming));
      const card = screen.getByTestId('drawio-card-mock');
      expect(card.getAttribute('data-xml')).toContain('<mxfile>');
      expect(screen.queryByTestId('code-block')).not.toBeInTheDocument();
    });

    it('leaves a ```mermaid fence a mermaid diagram', () => {
      render(view(['```mermaid', 'graph TD', 'A-->B', '```'].join('\n'), streaming));
      expect(screen.getByTestId('mermaid')).toBeInTheDocument();
      expect(screen.queryByTestId('drawio-card-mock')).not.toBeInTheDocument();
    });

    it('does not spend a code-block index on a diagram', () => {
      render(
        view(
          ['```drawio', MXFILE, '```', '', '```python', 'print(1)', '```'].join('\n'),
          streaming,
        ),
      );
      expect(screen.getByTestId('code-block')).toHaveAttribute('data-block-index', '0');
    });

    it('leaves every other fence a code block', () => {
      render(view(['```js', 'const a = 1;', '```'].join('\n'), streaming));
      expect(screen.getByTestId('code-block')).toHaveAttribute('data-lang', 'js');
    });
  });
});
