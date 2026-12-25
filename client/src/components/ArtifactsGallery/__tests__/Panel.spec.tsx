import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import ArtifactsGalleryPanel from '../Panel';
import { chatArtifactKey, previewDocument, rendersInFrame } from '../utils';

const mockNavigate = jest.fn();
const mockFetchNextPage = jest.fn();
let mockQuery: Record<string, unknown> = {};

jest.mock('react-router-dom', () => ({ useNavigate: () => mockNavigate }));
jest.mock('~/hooks', () => ({ useLocalize: () => (key: string) => key }));
jest.mock('~/hooks/Nav/useDrawerViewport', () => () => false);
jest.mock('~/hooks/Nav/useSidebarToggle', () => () => ({ setSidebarOpen: jest.fn() }));
jest.mock('~/data-provider/ArtifactsGallery', () => ({
  useArtifactsGalleryQuery: () => mockQuery,
}));
jest.mock('@librechat/client', () => ({
  Spinner: () => <span role="status" />,
  Button: ({
    variant: _variant,
    size: _size,
    ...props
  }: React.ComponentProps<'button'> & { variant?: string; size?: string }) => (
    <button type="button" {...props} />
  ),
}));

const calc = {
  id: 'm1:calc',
  conversationId: 'c1',
  conversationTitle: 'Heat pump research',
  messageId: 'm1',
  identifier: 'calc',
  type: 'text/html',
  title: 'Radiator calculator',
  createdAt: '2026-12-20T10:00:00.000Z',
  content: '<input type="number">',
  truncated: false,
};
const script = {
  ...calc,
  id: 'm2:py',
  messageId: 'm2',
  type: 'application/vnd.code',
  title: 'sum.py',
  content: 'print(1)',
};

describe('ArtifactsGalleryPanel', () => {
  beforeEach(() => {
    mockNavigate.mockReset();
    mockQuery = {
      isLoading: false,
      isError: false,
      data: { pages: [{ items: [calc, script], nextCursor: 'x' }] },
      hasNextPage: true,
      isFetchingNextPage: false,
      fetchNextPage: mockFetchNextPage,
    };
  });

  it('lists artifacts with their chat, previews one and opens it in its chat', () => {
    render(<ArtifactsGalleryPanel />);
    const rows = screen.getAllByTestId('artifacts-gallery-item');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent('Radiator calculator');
    expect(rows[0]).toHaveTextContent('Heat pump research');

    fireEvent.click(screen.getByRole('button', { name: /Radiator calculator/ }));
    expect(screen.getByTestId('artifacts-gallery-frame')).toHaveAttribute(
      'sandbox',
      'allow-scripts',
    );

    fireEvent.click(screen.getByTestId('artifacts-gallery-open'));
    expect(mockNavigate).toHaveBeenCalledWith('/c/c1');

    fireEvent.click(screen.getByRole('button', { name: /sum\.py/ }));
    expect(screen.getByTestId('artifacts-gallery-source')).toHaveTextContent('print(1)');

    fireEvent.click(screen.getByRole('button', { name: 'com_ui_load_more' }));
    expect(mockFetchNextPage).toHaveBeenCalled();
  });

  it('says so when there is nothing yet', () => {
    mockQuery = {
      ...mockQuery,
      data: { pages: [{ items: [], nextCursor: null }] },
      hasNextPage: false,
    };
    render(<ArtifactsGalleryPanel />);
    expect(screen.getByText('com_ui_artifacts_gallery_empty')).toBeInTheDocument();
  });
});

describe('gallery utils', () => {
  it('builds the same trigger key the chat gives the artifact', () => {
    expect(chatArtifactKey(calc)).toBe('calc_text/html_radiator_calculator_m1');
  });

  it('frames only what renders, and adds Tailwind and field styles to the document', () => {
    expect(rendersInFrame('text/html')).toBe(true);
    expect(rendersInFrame('application/vnd.react')).toBe(false);
    expect(previewDocument('<p>x</p>')).toContain('<body><p>x</p></body>');
    expect(previewDocument('<html><head><title>t</title></head></html>')).toMatch(
      /<head><meta charset="utf-8"><script src="https:\/\/cdn\.tailwindcss\.com/,
    );
  });
});
