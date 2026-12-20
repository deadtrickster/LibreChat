import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { QueryKeys, request } from 'librechat-data-provider';
import LetibotPair from '../LetibotPair';

jest.mock('librechat-data-provider', () => ({
  ...jest.requireActual('librechat-data-provider'),
  request: { post: jest.fn() },
}));

const post = request.post as jest.Mock;
const ENDPOINT = 'letibot';

const START = {
  pairId: 'pair-1',
  code: 'K7Q-4FX',
  expires_in: 300,
  expires_at: new Date(Date.now() + 300_000).toISOString(),
  interval: 2,
};

const startCalls = () => post.mock.calls.filter(([url]) => String(url).endsWith('/pair/start'));
const pollCalls = () => post.mock.calls.filter(([url]) => String(url).endsWith('/pair/poll'));
const cancelCalls = () => post.mock.calls.filter(([url]) => String(url).endsWith('/pair/cancel'));

function mount() {
  const queryClient = new QueryClient();
  const invalidate = jest.spyOn(queryClient, 'invalidateQueries');
  render(
    <QueryClientProvider client={queryClient}>
      <LetibotPair endpoint={ENDPOINT} />
    </QueryClientProvider>,
  );
  return { queryClient, invalidate };
}

async function click(name: string) {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name }));
  });
}

async function advance(ms: number) {
  await act(async () => {
    jest.advanceTimersByTime(ms);
  });
}

beforeEach(() => {
  jest.useFakeTimers();
});

afterEach(() => {
  jest.useRealTimers();
});

describe('letibot pairing panel', () => {
  test('asks for a code, shows it with the instruction, and polls at the server interval', async () => {
    post.mockResolvedValueOnce(START);
    mount();

    expect(screen.getByRole('button', { name: 'Link letibot' })).toBeInTheDocument();
    await click('Link letibot');

    expect(String(startCalls()[0][0])).toMatch(/\/api\/letibot\/pair\/start$/);
    expect(startCalls()[0][1]).toEqual({ endpoint: ENDPOINT });
    expect(screen.getByTestId('letibot-pair-code')).toHaveTextContent('K7Q-4FX');
    expect(screen.getByText('type /login chat K7Q-4FX in a letibot head')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();

    post.mockResolvedValueOnce({ state: 'pending', interval: 3 });
    await advance(1999);
    expect(pollCalls()).toHaveLength(0);
    await advance(1);
    expect(pollCalls()).toHaveLength(1);
    expect(pollCalls()[0][1]).toEqual({ pairId: 'pair-1' });
    expect(screen.getByTestId('letibot-pair-code')).toBeInTheDocument();

    post.mockResolvedValueOnce({ state: 'pending', interval: 3 });
    await advance(2999);
    expect(pollCalls()).toHaveLength(1);
    await advance(1);
    expect(pollCalls()).toHaveLength(2);
  });

  test('approved becomes a linked state and refreshes the key and model list', async () => {
    post.mockResolvedValueOnce(START);
    const { invalidate } = mount();
    await click('Link letibot');

    post.mockResolvedValueOnce({ state: 'approved', label: 'librechat:alex' });
    await advance(2000);

    expect(screen.getByText('Linked to letibot (librechat:alex)')).toBeInTheDocument();
    expect(screen.queryByTestId('letibot-pair-code')).not.toBeInTheDocument();
    expect(invalidate).toHaveBeenCalledWith([QueryKeys.name, ENDPOINT]);
    expect(invalidate).toHaveBeenCalledWith([QueryKeys.models]);
    expect(invalidate).toHaveBeenCalledWith([QueryKeys.tokenConfig]);
  });

  test('expired code says so and offers a new one', async () => {
    post.mockResolvedValueOnce(START);
    mount();
    await click('Link letibot');

    post.mockResolvedValueOnce({ state: 'expired' });
    await advance(2000);

    expect(screen.getByText('The code expired. Ask for a new one.')).toBeInTheDocument();
    expect(screen.queryByTestId('letibot-pair-code')).not.toBeInTheDocument();

    post.mockResolvedValueOnce({ ...START, pairId: 'pair-2', code: 'NEW-111' });
    await click('Link letibot');
    expect(screen.getByTestId('letibot-pair-code')).toHaveTextContent('NEW-111');
    expect(startCalls()).toHaveLength(2);
  });

  test('denied shows the head reason and can be retried', async () => {
    post.mockResolvedValueOnce(START);
    mount();
    await click('Link letibot');

    post.mockResolvedValueOnce({ state: 'denied', reason: 'the operator said no' });
    await advance(2000);

    expect(
      screen.getByText('The letibot head denied the login. the operator said no'),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Link letibot' })).toBeInTheDocument();
  });

  test('cancel tells the server, stops polling and can be started again', async () => {
    post.mockResolvedValueOnce(START);
    mount();
    await click('Link letibot');

    post.mockResolvedValueOnce({ state: 'denied' });
    await click('Cancel');

    expect(cancelCalls()).toHaveLength(1);
    expect(cancelCalls()[0][1]).toEqual({ pairId: 'pair-1' });
    expect(screen.getByText('Pairing cancelled.')).toBeInTheDocument();

    await advance(10_000);
    expect(pollCalls()).toHaveLength(0);
    expect(screen.getByRole('button', { name: 'Link letibot' })).toBeInTheDocument();
  });

  test('a refused start shows the server message and offers a retry', async () => {
    post.mockRejectedValueOnce({
      response: { data: { error: 'endpoint letibot does not set letibotPairing: true' } },
    });
    mount();
    await click('Link letibot');

    expect(
      screen.getByText('endpoint letibot does not set letibotPairing: true'),
    ).toBeInTheDocument();
    expect(screen.queryByTestId('letibot-pair-code')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Link letibot' })).toBeInTheDocument();
  });

  test('a failed poll ends in an error state and stops polling', async () => {
    post.mockResolvedValueOnce(START);
    mount();
    await click('Link letibot');

    post.mockRejectedValueOnce({ response: { data: { error: 'unknown pairing' } } });
    await advance(2000);

    expect(screen.getByText('unknown pairing')).toBeInTheDocument();
    await advance(10_000);
    expect(pollCalls()).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Link letibot' })).toBeInTheDocument();
  });
});
