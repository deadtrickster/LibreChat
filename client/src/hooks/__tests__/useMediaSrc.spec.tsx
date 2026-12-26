import React from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import { useMediaSrc, isAuthenticatedMediaPath } from '../useMediaSrc';

const mockGetResponse = jest.fn();

jest.mock('librechat-data-provider', () => ({
  request: { getResponse: (...args: unknown[]) => mockGetResponse(...args) },
}));

const getResponse = mockGetResponse;

const MEDIA = '/api/letibot/media/m-abc?endpoint=letibot&model=s%40staging';

/** A picture drawn from whatever the hook resolved its source to, and what it said about it. */
function Picture({ src, enabled = true }: { src: string; enabled?: boolean }) {
  const { src: resolved, failed } = useMediaSrc(src, enabled);
  return (
    <>
      <img data-testid="picture" alt="pic" src={resolved || undefined} />
      <span data-testid="failed">{failed ? 'failed' : 'ok'}</span>
    </>
  );
}

describe('useMediaSrc', () => {
  const blob = new Blob(['bytes'], { type: 'image/png' });
  const createObjectURL = jest.fn(() => 'blob:made');
  const revokeObjectURL = jest.fn();

  beforeAll(() => {
    /* jsdom has no object URLs of its own. */
    Object.defineProperty(URL, 'createObjectURL', { value: createObjectURL, configurable: true });
    Object.defineProperty(URL, 'revokeObjectURL', { value: revokeObjectURL, configurable: true });
  });

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('takes a path the browser may read as it stands, and asks for nothing', () => {
    expect(isAuthenticatedMediaPath('/images/user/shot.png')).toBe(false);
    expect(isAuthenticatedMediaPath(MEDIA)).toBe(true);
    render(<Picture src="/images/user/shot.png" />);
    expect(screen.getByTestId('picture')).toHaveAttribute('src', '/images/user/shot.png');
    expect(screen.getByTestId('failed')).toHaveTextContent('ok');
    expect(getResponse).not.toHaveBeenCalled();
  });

  it('reads a route that needs the user own key through the app, and draws it from an object URL', async () => {
    getResponse.mockResolvedValue({ data: blob });
    render(<Picture src={MEDIA} />);
    expect(screen.getByTestId('picture')).not.toHaveAttribute('src');
    await waitFor(() => {
      expect(screen.getByTestId('picture')).toHaveAttribute('src', 'blob:made');
    });
    expect(getResponse).toHaveBeenCalledWith(MEDIA, { responseType: 'blob' });
    expect(createObjectURL).toHaveBeenCalledWith(blob);
  });

  it('says a refusal, so the row can name the item instead of drawing a broken frame', async () => {
    getResponse.mockRejectedValueOnce({ response: { status: 403 } });
    render(<Picture src={`${MEDIA}&refused-once`} />);
    await waitFor(() => {
      expect(screen.getByTestId('failed')).toHaveTextContent('failed');
    });
    expect(screen.getByTestId('picture')).not.toHaveAttribute('src');
  });

  it('asks for nothing while the row is off screen, and reads the item once it is on screen', async () => {
    getResponse.mockResolvedValue({ data: blob });
    const offscreen = `${MEDIA}&offscreen`;
    const { rerender } = render(<Picture src={offscreen} enabled={false} />);
    expect(getResponse).not.toHaveBeenCalled();
    rerender(<Picture src={offscreen} enabled />);
    await waitFor(() => {
      expect(screen.getByTestId('picture')).toHaveAttribute('src', 'blob:made');
    });
    expect(getResponse).toHaveBeenCalledTimes(1);
  });

  it('reads one item once for a row that mounts twice, and leaves a refusal to be asked again', async () => {
    getResponse.mockResolvedValue({ data: blob });
    const first = render(<Picture src={`${MEDIA}&twice`} />);
    await waitFor(() => expect(getResponse).toHaveBeenCalledTimes(1));
    first.unmount();
    render(<Picture src={`${MEDIA}&twice`} />);
    await waitFor(() => expect(screen.getByTestId('picture')).toHaveAttribute('src', 'blob:made'));
    expect(getResponse).toHaveBeenCalledTimes(1);

    getResponse
      .mockRejectedValueOnce({ response: { status: 404 } })
      .mockResolvedValue({ data: blob });
    const refused = render(<Picture src={`${MEDIA}&again`} />);
    await waitFor(() => expect(getResponse).toHaveBeenCalledTimes(2));
    refused.unmount();
    render(<Picture src={`${MEDIA}&again`} />);
    await waitFor(() => expect(getResponse).toHaveBeenCalledTimes(3));
  });

  it('asks again after a dropped read, and draws the picture once it answers', async () => {
    jest.useFakeTimers();
    try {
      getResponse
        .mockRejectedValueOnce(new Error('Network Error'))
        .mockRejectedValueOnce({ response: { status: 502 } })
        .mockResolvedValue({ data: blob });
      render(<Picture src={`${MEDIA}&dropped`} />);
      await act(async () => {
        await jest.advanceTimersByTimeAsync(1_000);
      });
      await act(async () => {
        await jest.advanceTimersByTimeAsync(2_000);
      });
      expect(getResponse).toHaveBeenCalledTimes(3);
      expect(screen.getByTestId('failed')).toHaveTextContent('ok');
      expect(screen.getByTestId('picture')).toHaveAttribute('src', 'blob:made');
    } finally {
      jest.useRealTimers();
    }
  });
});
