import React from 'react';
import { RecoilRoot } from 'recoil';
import { fireEvent, render, screen } from '@testing-library/react';
import type { TStartupConfig } from 'librechat-data-provider';
import { MCPAppsPolicyProvider } from '~/Providers/MCPAppsPolicyContext';
import Markdown from '~/components/Chat/Messages/Content/Markdown';
import { splitLibraryText } from '../remarkLibrary';
import { libraryViewer } from '../store';

jest.mock('~/hooks/Messages/useConversationUIResources', () => ({
  useConversationUIResources: jest.fn(() => new Map()),
}));

const renderMarkdown = (content: string) =>
  render(
    <RecoilRoot>
      <MCPAppsPolicyProvider startupConfig={{} as TStartupConfig} ready>
        <Markdown content={content} isLatestMessage={false} />
      </MCPAppsPolicyProvider>
    </RecoilRoot>,
  );

afterEach(() => libraryViewer.close());

describe('library citations and verdicts in an answer', () => {
  it('draws a verdict badge and a chip per cite, the rest stays text', () => {
    renderMarkdown(
      '[PARTIAL] The Moon is far [cite:b2.-.f4] and light is fast [cite:ba53ac3034afe.115.pc38e8f7144e9].',
    );
    const badge = screen.getByTestId('library-verdict');
    expect(badge.getAttribute('data-verdict')).toBe('PARTIAL');
    expect(badge.textContent).toContain('Partly supported');
    const chips = screen.getAllByTestId('library-cite');
    expect(chips.map((c) => c.getAttribute('data-cite'))).toEqual([
      'b2.-.f4',
      'ba53ac3034afe.115.pc38e8f7144e9',
    ]);
    expect(chips[0].textContent).toContain('source');
    expect(chips[1].textContent).toContain('p. 115');
    expect(document.body.textContent).not.toContain('[cite:');
    expect(document.body.textContent).toContain('The Moon is far');
  });

  it('a chip opens the viewer on its cite', () => {
    renderMarkdown('Light [cite:b1.12.p0123456789ab]');
    fireEvent.click(screen.getByTestId('library-cite'));
    expect(libraryViewer.get()).toEqual({ cite: 'b1.12.p0123456789ab', q: undefined });
  });

  it('leaves code, a mid-sentence verdict and malformed cites alone', () => {
    renderMarkdown('Say `[cite:b1.12.p0123456789ab]` and then [SUPPORTED] or [cite:not a cite].');
    expect(screen.queryByTestId('library-cite')).toBeNull();
    expect(screen.queryByTestId('library-verdict')).toBeNull();
    expect(document.body.textContent).toContain('[cite:b1.12.p0123456789ab]');
  });

  it('a verdict opens only its own paragraph', () => {
    renderMarkdown('[NOT COVERED] The library is silent.\n\nSecond paragraph.');
    expect(screen.getByTestId('library-verdict').getAttribute('data-verdict')).toBe('NOT COVERED');
    expect(document.body.textContent).not.toContain('[NOT COVERED]');
  });
});

describe('splitLibraryText', () => {
  it('cuts text, chips and verdict in order', () => {
    const parts = splitLibraryText('[SUPPORTED] a [cite:x.1.pabc] b', true);
    expect(parts.map((p) => p.type)).toEqual(['library-verdict', 'text', 'library-cite', 'text']);
  });
  it('ignores a verdict away from a paragraph start', () => {
    expect(splitLibraryText('[SUPPORTED] a', false).map((p) => p.type)).toEqual(['text']);
  });
});
