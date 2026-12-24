/**
 * A picture a letibot session made is selectable in one's own chat (S13): the thumbnail is
 * named by its media id, shows the selection's outline and Select, and a click that selects
 * (a kid's tap) does not also open the gallery. Outside a chat it stays a plain thumbnail.
 */
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import type { LetibotMediaItem } from 'librechat-data-provider';
import { MessageContext } from '~/Providers/MessageContext';
import { MediaImage } from '../MediaImage';

jest.mock('~/hooks', () => ({ useLocalize: () => (key: string) => key }));

jest.mock('../useMediaItem', () => ({
  useMediaItem: () => ({
    status: 'ready',
    url: 'blob:media-1',
    blob: new Blob(),
    contentType: 'image/png',
  }),
}));

const mockSelection = jest.fn();
let mockSelects = false;
jest.mock('~/selection/image/useImageSelection', () => ({
  useImageSelection: (input: unknown) => {
    mockSelection(input);
    return {
      enabled: true,
      displaySrc: 'blob:version-2',
      outlines: <svg data-testid="outline" />,
      selectButton: <button type="button" data-testid="select-open" />,
      strip: <div data-testid="strip" />,
      editor: null,
      onImageClick: () => mockSelects,
      onImageLoad: () => undefined,
      tapSelects: mockSelects,
    };
  },
}));

const item = {
  id: 'm-abc123',
  kind: 'image',
  name: 'chart.png',
  width: 320,
  height: 200,
} as unknown as LetibotMediaItem;

function renderIn(conversationId: string | null, onOpen = jest.fn()) {
  render(
    <MessageContext.Provider
      value={{ messageId: 'msg-1', isExpanded: false, conversationId: conversationId ?? undefined }}
    >
      <MediaImage item={item} endpoint="letibot" model="s@box" active onOpen={onOpen} />
    </MessageContext.Provider>,
  );
  return onOpen;
}

beforeEach(() => {
  mockSelection.mockClear();
  mockSelects = false;
});

it('selects the picture by its media id, shows the current version, and still opens', () => {
  const onOpen = renderIn('convo-1');
  expect(mockSelection).toHaveBeenCalledWith({
    src: 'blob:media-1',
    alt: 'chart.png',
    fileId: 'media-m-abc123',
  });
  expect(screen.getByTestId('letibot-media-image-frame')).toBeInTheDocument();
  expect(screen.getByTestId('outline')).toBeInTheDocument();
  expect(screen.getByTestId('select-open')).toBeInTheDocument();
  expect(screen.getByTestId('strip')).toBeInTheDocument();
  expect(screen.getByRole('img')).toHaveAttribute('src', 'blob:version-2');
  fireEvent.click(screen.getByTestId('letibot-media-image'));
  expect(onOpen).toHaveBeenCalledTimes(1);
});

it('does not open the gallery when the click selected', () => {
  mockSelects = true;
  const onOpen = renderIn('convo-1');
  fireEvent.click(screen.getByTestId('letibot-media-image'));
  expect(onOpen).not.toHaveBeenCalled();
});

it('stays a plain thumbnail outside a chat', () => {
  const onOpen = renderIn(null);
  expect(mockSelection).not.toHaveBeenCalled();
  expect(screen.queryByTestId('letibot-media-image-frame')).toBeNull();
  expect(screen.getByRole('img')).toHaveAttribute('src', 'blob:media-1');
  fireEvent.click(screen.getByTestId('letibot-media-image'));
  expect(onOpen).toHaveBeenCalledTimes(1);
});

it('a picture the session offers as an edit: Accept goes at once, Reject waits for the next message', () => {
  const { getDefaultStore } = jest.requireActual('jotai') as typeof import('jotai');
  const { pendingProposalEditsByConvoId } = jest.requireActual(
    '@librechat/chat/react',
  ) as typeof import('@librechat/chat/react');
  const offered = {
    ...item,
    proposal: { id: 'p2', state: 'proposed', base_version: 3 },
  } as unknown as LetibotMediaItem;
  const view = (one: LetibotMediaItem) => (
    <MessageContext.Provider
      value={{ messageId: 'msg-1', isExpanded: false, conversationId: 'convo-p' }}
    >
      <MediaImage item={one} endpoint="letibot" model="s@box" active />
    </MessageContext.Provider>
  );
  const { unmount } = render(view(offered));
  fireEvent.click(screen.getByRole('button', { name: /com_ui_image_proposal_accept/ }));
  expect(screen.getByTestId('letibot-media-proposal-answered')).toHaveTextContent(
    'com_ui_image_proposal_accepted',
  );
  unmount();
  render(view({ ...offered, id: 'm-other' } as LetibotMediaItem));
  fireEvent.click(screen.getByRole('button', { name: /com_ui_image_proposal_reject/ }));
  const pending = getDefaultStore().get(pendingProposalEditsByConvoId('convo-p'));
  expect(pending.map((one) => [one.text, one.send])).toEqual([
    ['accepted proposal p2 (image) as v4', true],
    ['rejected proposal p2 (image)', false],
  ]);
});
