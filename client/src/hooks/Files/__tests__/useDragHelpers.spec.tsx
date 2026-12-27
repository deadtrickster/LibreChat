import { renderHook } from '@testing-library/react';
import type { DropTargetMonitor } from 'react-dnd';
import useDragHelpers from '../useDragHelpers';

type DropSpec = {
  drop: (item: { files: File[]; dataTransfer?: DataTransfer }, monitor: DropTargetMonitor) => void;
};

let spec: DropSpec | null = null;
const routeFiles = jest.fn();
const image = new File(['png'], 'image.png', { type: 'image/png' });

jest.mock('react-dnd', () => ({
  useDrop: (factory: () => DropSpec) => {
    spec = factory();
    return [{ canDrop: true, isOver: false }, jest.fn()];
  },
}));
jest.mock('react-dnd-html5-backend', () => ({ NativeTypes: { FILE: '__NATIVE_FILE__' } }));
jest.mock('@librechat/client', () => ({ useToastContext: () => ({ showToast: jest.fn() }) }));
jest.mock('~/Providers/ChatContext', () => ({
  useChatContext: () => ({ conversation: { endpoint: 'agents' } }),
}));
jest.mock('~/Providers', () => ({ useUploadModalContext: () => ({ openModal: jest.fn() }) }));
jest.mock('../useFileUploadRouter', () => () => routeFiles);
jest.mock('../useUploadOptions', () => () => ({
  getOptions: () => [],
  isConfigResolved: true,
  isUnifiedMode: true,
  uploadsDisabled: false,
}));
jest.mock('../../useLocalize', () => () => (key: string) => key);
jest.mock('../pageDrop', () => ({
  usableDroppedFiles: () => [],
  inPageImageUrl: () => 'https://chat.example.test/assets/cat.png',
  isOverComposer: (point: { x: number; y: number } | null) => point != null && point.y > 500,
  fileFromImageUrl: () => Promise.resolve(image),
}));

const monitorAt = (y: number) =>
  ({ didDrop: () => false, getClientOffset: () => ({ x: 10, y }) }) as unknown as DropTargetMonitor;
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

/** An image dragged back from the page attaches only where the drop lands on the composer. */
describe('useDragHelpers page drop', () => {
  beforeEach(() => routeFiles.mockClear());

  it('attaches the image dropped over the composer', async () => {
    renderHook(() => useDragHelpers());
    spec?.drop({ files: [] }, monitorAt(700));
    await flush();
    expect(routeFiles).toHaveBeenCalledWith([image]);
  });

  it('ignores the image dropped over the chat', async () => {
    renderHook(() => useDragHelpers());
    spec?.drop({ files: [] }, monitorAt(100));
    await flush();
    expect(routeFiles).not.toHaveBeenCalled();
  });
});
