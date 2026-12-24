import React from 'react';
import { fireEvent, render, screen, act } from '@testing-library/react';
import LibraryViewerHost from '../LibraryViewer';
import { libraryViewer } from '../store';
import { markedText } from '../marks';

const mockPage = {
  cite_id: 'ba53.115.pc38e8f7144e9',
  kind: 'pdf',
  title: 'Predictably Irrational',
  author: 'Dan Ariely',
  page: 115,
  pages: 352,
  text: 'Intro. The campout at Duke was an experiment. More.',
  highlights: [[7, 45]],
  terms: [],
  boxes: [
    [0.1, 0.2, 0.9, 0.25],
    [0.1, 0.26, 0.5, 0.3],
  ],
  aspect: 1.29,
  image_url: '/api/library/pageimg?book=ba53&page=115',
};
const mockState = {
  page: { isLoading: false, isError: false, data: mockPage as unknown },
  img: 'blob:page',
};

jest.mock('../api', () => ({
  useLibraryPageQuery: () => mockState.page,
  useLibraryPageImage: () => ({ data: mockState.img }),
}));

beforeAll(() => {
  Element.prototype.scrollIntoView = jest.fn();
});
afterEach(() => act(() => libraryViewer.close()));

test('nothing until a cite is opened, then the page with its boxes', () => {
  render(<LibraryViewerHost />);
  expect(screen.queryByTestId('library-viewer')).toBeNull();
  act(() => libraryViewer.open('ba53.115.pc38e8f7144e9'));
  expect(screen.getByRole('dialog', { name: 'Cited page' })).toBeTruthy();
  expect(screen.getByText('Predictably Irrational')).toBeTruthy();
  expect(screen.getByText('Dan Ariely · p. 115 of 352')).toBeTruthy();
  const boxes = screen.getAllByTestId('library-box');
  expect(boxes).toHaveLength(2);
  expect(boxes[0].style.left).toBe('10%');
  expect(boxes[0].style.top).toBe('20%');
  expect(boxes[0].style.width).toBe('80%');
  expect(screen.getByRole('img').getAttribute('src')).toBe('blob:page');
  expect(screen.getByTestId('library-passage').textContent).toBe(
    'The campout at Duke was an experiment.',
  );
});

test('Escape and the close button close it', () => {
  render(<LibraryViewerHost />);
  act(() => libraryViewer.open('ba53.115.pc38e8f7144e9'));
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(screen.queryByTestId('library-viewer')).toBeNull();
  act(() => libraryViewer.open('ba53.115.pc38e8f7144e9'));
  fireEvent.click(screen.getByTestId('library-viewer-close'));
  expect(screen.queryByTestId('library-viewer')).toBeNull();
});

test('a page that cannot be opened says so', () => {
  mockState.page = { isLoading: false, isError: true, data: undefined };
  render(<LibraryViewerHost />);
  act(() => libraryViewer.open('x.-.pabc'));
  expect(screen.getByRole('alert').textContent).toContain('could not be opened');
  mockState.page = { isLoading: false, isError: false, data: mockPage };
});

test('markedText: passage beats term, pieces keep the text whole', () => {
  const { container } = render(<p>{markedText('one two three four', [[4, 13]], [[0, 7]])}</p>);
  expect(container.textContent).toBe('one two three four');
  expect(container.querySelectorAll('mark[data-testid="library-passage"]')).toHaveLength(2);
  expect(container.querySelectorAll('mark').length).toBe(3);
});
