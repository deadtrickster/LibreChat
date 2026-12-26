/**
 * The preview over its sandbox frame: loading until the client says `done`, an error with Retry
 * and Open raw when the host never answers, and a late answer that still clears it.
 */
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { ArtifactPreview, PREVIEW_TIMEOUT_MS } from '../ArtifactPreview';

type Listener = (message: { type: string }) => void;
const mockListeners: Listener[] = [];
let mockMounts = 0;

jest.mock('@codesandbox/sandpack-react/unstyled', () => {
  const ReactModule = jest.requireActual<typeof import('react')>('react');
  return {
    SandpackProvider: ({ children }: { children: React.ReactNode }) => {
      ReactModule.useEffect(() => {
        mockMounts++;
      }, []);
      return <div data-testid="sandpack">{children}</div>;
    },
    SandpackPreview: () => <iframe title="preview" />,
    useSandpack: () => ({
      sandpack: { status: 'running' },
      listen: (listener: Listener) => {
        mockListeners.push(listener);
        return () => {
          const at = mockListeners.indexOf(listener);
          if (at >= 0) {
            mockListeners.splice(at, 1);
          }
        };
      },
    }),
  };
});

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
}));

jest.mock('@librechat/client', () => ({
  Spinner: () => <span data-testid="spinner" />,
}));

const html = '<h1>Radiator</h1>';

function renderPreview() {
  return render(
    <ArtifactPreview
      files={{ 'index.html': html }}
      fileKey="index.html"
      template="static"
      sharedProps={{}}
      previewRef={{ current: null } as never}
    />,
  );
}

const say = (type: string) => act(() => mockListeners.forEach((listener) => listener({ type })));

beforeEach(() => {
  jest.useFakeTimers();
  mockListeners.length = 0;
  mockMounts = 0;
});

afterEach(() => {
  jest.useRealTimers();
});

test('loading until the client is done, then nothing over the frame', () => {
  renderPreview();
  expect(screen.getByTestId('artifact-preview-loading')).toBeInTheDocument();
  say('done');
  expect(screen.queryByTestId('artifact-preview-loading')).toBeNull();
  expect(screen.queryByTestId('artifact-preview-failed')).toBeNull();
});

test('a host that never answers shows Retry and Open raw; Retry builds the client again', () => {
  renderPreview();
  act(() => {
    jest.advanceTimersByTime(PREVIEW_TIMEOUT_MS);
  });
  expect(screen.getByTestId('artifact-preview-failed')).toBeInTheDocument();
  expect(screen.getByTestId('artifact-preview-raw')).toBeInTheDocument();
  const before = mockMounts;
  fireEvent.click(screen.getByTestId('artifact-preview-retry'));
  expect(mockMounts).toBe(before + 1);
  expect(screen.getByTestId('artifact-preview-loading')).toBeInTheDocument();
});

test('a late answer after the error still shows the preview', () => {
  renderPreview();
  act(() => {
    jest.advanceTimersByTime(PREVIEW_TIMEOUT_MS);
  });
  expect(screen.getByTestId('artifact-preview-failed')).toBeInTheDocument();
  say('done');
  expect(screen.queryByTestId('artifact-preview-failed')).toBeNull();
});

test('Open raw opens the source as plain text, never as a page', () => {
  const open = jest.spyOn(window, 'open').mockReturnValue(null);
  const created: Blob[] = [];
  const createObjectURL = jest.fn((blob: Blob) => {
    created.push(blob);
    return 'blob:raw';
  });
  Object.assign(window.URL, { createObjectURL, revokeObjectURL: jest.fn() });
  renderPreview();
  act(() => {
    jest.advanceTimersByTime(PREVIEW_TIMEOUT_MS);
  });
  fireEvent.click(screen.getByTestId('artifact-preview-raw'));
  expect(created[0].type).toBe('text/plain;charset=utf-8');
  expect(open).toHaveBeenCalledWith('blob:raw', '_blank', 'noopener,noreferrer');
  open.mockRestore();
});
