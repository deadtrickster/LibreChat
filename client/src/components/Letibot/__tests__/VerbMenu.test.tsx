import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { LetibotVerb } from 'librechat-data-provider';

const mockGet = jest.fn();
const mockPost = jest.fn();

jest.mock('librechat-data-provider', () => {
  const actual = jest.requireActual('librechat-data-provider');
  return {
    ...actual,
    request: {
      ...actual.request,
      get: (...args: unknown[]) => mockGet(...args),
      post: (...args: unknown[]) => mockPost(...args),
    },
  };
});

import LetibotVerbMenu, { useLetibotVerbOverflow } from '../Verbs';
import { OWNER_ONLY_MESSAGE } from '~/data-provider/Letibot/verbs';

const verb = (name: string, over: Partial<LetibotVerb> = {}): LetibotVerb => ({
  verb: name,
  args: '',
  about: '',
  ...over,
});

const VERBS: LetibotVerb[] = [
  verb('compact', { about: 'Summarize the conversation and start a new context' }),
  verb('model', { args: '[model]', about: 'Show or set the model' }),
  verb('effort', { args: '[off|low|medium|high|max]', about: 'Reasoning effort' }),
  verb('notify', { args: '<text>', about: 'Send a desktop notification' }),
];

/** What a session on an older head lists: no `notify`. */
const SHORT_LIST: LetibotVerb[] = VERBS.filter((entry) => entry.verb !== 'notify');

const verbItem = (name: string): HTMLElement =>
  screen.getAllByTestId('letibot-verb-item').find((el) => el.dataset.verb === name) as HTMLElement;

type MenuProps = React.ComponentProps<typeof LetibotVerbMenu>;

function renderMenu(props: Partial<MenuProps> = {}) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const anchorRef = React.createRef<HTMLDivElement>();
  const result = render(
    <QueryClientProvider client={client}>
      <div ref={anchorRef} data-testid="composer-box">
        <textarea data-testid="composer-input" />
        <LetibotVerbMenu endpoint="letibot" model="session@box1" anchorRef={anchorRef} {...props} />
      </div>
      <input data-testid="outside-input" />
    </QueryClientProvider>,
  );
  return { ...result, anchorRef };
}

/** Opens the menu the way a user does and waits for the list to arrive. */
async function openMenu() {
  fireEvent.click(screen.getByTestId('letibot-verbs-trigger'));
  await screen.findByTestId('letibot-verbs-popover');
}

async function pick(name: string) {
  fireEvent.click(await waitFor(() => verbItem(name)));
  await screen.findByTestId('letibot-verb-run');
}

beforeEach(() => {
  localStorage.clear();
  mockGet.mockImplementation((url: string) =>
    url.includes('/api/letibot/verbs') ? Promise.resolve({ verbs: VERBS }) : Promise.resolve({}),
  );
  mockPost.mockImplementation((_url: string, payload: { line: string }) =>
    Promise.resolve({ verb: payload.line.split(' ')[0].slice(1), ok: true, text: 'done' }),
  );
});

describe("the composer's verb menu", () => {
  it('is not rendered for a chat that is not a letibot session', () => {
    renderMenu({ endpoint: 'gpt-4' });
    expect(screen.queryByTestId('letibot-verbs-trigger')).toBeNull();
    expect(mockGet).not.toHaveBeenCalled();
  });

  it('lists the verbs head offers, with the arguments each takes', async () => {
    renderMenu();
    await openMenu();
    expect(screen.getAllByTestId('letibot-verb-item').map((el) => el.dataset.verb)).toEqual([
      'compact',
      'model',
      'effort',
      'notify',
    ]);
    expect(verbItem('effort')).toHaveTextContent('/effort [off|low|medium|high|max]');
    expect(verbItem('compact')).toHaveTextContent(
      'Summarize the conversation and start a new context',
    );
    expect(mockGet).toHaveBeenCalledWith(
      expect.stringContaining('/api/letibot/verbs?endpoint=letibot&model=session%40box1'),
    );
  });

  it('lists only the verbs head still lists', async () => {
    mockGet.mockImplementation(() => Promise.resolve({ verbs: SHORT_LIST }));
    renderMenu();
    await openMenu();
    expect(screen.getAllByTestId('letibot-verb-item')).toHaveLength(SHORT_LIST.length);
    expect(
      screen.getAllByTestId('letibot-verb-item').some((el) => el.dataset.verb === 'notify'),
    ).toBe(false);
  });

  it('says so when the session offers none', async () => {
    mockGet.mockResolvedValue({ verbs: [] });
    renderMenu();
    await openMenu();
    expect(screen.queryByTestId('letibot-verb-item')).toBeNull();
    expect(screen.getByTestId('letibot-verbs-popover')).toHaveTextContent(
      'This session offers no commands.',
    );
  });

  it('runs a verb with the arguments typed for it', async () => {
    renderMenu();
    await openMenu();
    await pick('effort');
    fireEvent.change(screen.getByTestId('letibot-verb-args'), { target: { value: 'low' } });
    fireEvent.click(screen.getByTestId('letibot-verb-run-button'));
    await waitFor(() =>
      expect(mockPost).toHaveBeenCalledWith(expect.stringContaining('/api/letibot/verb'), {
        endpoint: 'letibot',
        model: 'session@box1',
        line: '/effort low',
      }),
    );
    expect(await screen.findByTestId('letibot-verb-result')).toHaveTextContent('done');
  });

  it('runs a verb that takes no arguments on one click', async () => {
    renderMenu();
    await openMenu();
    await pick('compact');
    expect(screen.queryByTestId('letibot-verb-args')).toBeNull();
    fireEvent.click(screen.getByTestId('letibot-verb-run-button'));
    await waitFor(() =>
      expect(mockPost).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ line: '/compact' }),
      ),
    );
  });

  it('shows the sentence head answers when it did not do the thing', async () => {
    mockPost.mockResolvedValue({ verb: 'compact', ok: false, text: 'Nothing to compact yet.' });
    renderMenu();
    await openMenu();
    await pick('compact');
    fireEvent.click(screen.getByTestId('letibot-verb-run-button'));
    const result = await screen.findByTestId('letibot-verb-result');
    expect(result).toHaveTextContent('Nothing to compact yet.');
    expect(result).toHaveAttribute('data-ok', 'false');
  });

  it('tells a key that is not the session owner to pair an owner key', async () => {
    mockPost.mockRejectedValue({
      response: { status: 403, data: { error: { code: 'not_owner', message: 'forbidden' } } },
    });
    renderMenu();
    await openMenu();
    await pick('compact');
    fireEvent.click(screen.getByTestId('letibot-verb-run-button'));
    const refusal = await screen.findByTestId('letibot-verb-refusal');
    expect(refusal).toHaveTextContent(OWNER_ONLY_MESSAGE);
    expect(refusal).toHaveAttribute('data-code', 'not_owner');
  });

  it('shows the same sentence in place of a list the key may not read', async () => {
    mockGet.mockRejectedValue({
      response: { status: 403, data: { error: { code: 'not_owner', message: 'forbidden' } } },
    });
    renderMenu();
    fireEvent.click(screen.getByTestId('letibot-verbs-trigger'));
    expect(await screen.findByTestId('letibot-verbs-error')).toHaveTextContent(OWNER_ONLY_MESSAGE);
  });

  it('stays closed while a slash is typed, and opens on the shortcut', async () => {
    renderMenu();
    const composer = screen.getByTestId('composer-input');
    fireEvent.keyDown(composer, { key: '/' });
    expect(screen.queryByTestId('letibot-verbs-popover')).toBeNull();
    expect(mockGet).not.toHaveBeenCalled();

    fireEvent.keyDown(composer, { key: '/', ctrlKey: true });
    await screen.findByTestId('letibot-verbs-popover');
  });

  it('ignores the shortcut when the caret is not in the composer', async () => {
    renderMenu();
    fireEvent.keyDown(screen.getByTestId('outside-input'), { key: '/', ctrlKey: true });
    expect(screen.queryByTestId('letibot-verbs-popover')).toBeNull();
    expect(mockGet).not.toHaveBeenCalled();
  });
});

function OverflowHarness({ endpoint, model }: { endpoint?: string; model?: string }) {
  const verbs = useLetibotVerbOverflow({ endpoint, model });
  return (
    <>
      <ul>
        {verbs.items.map((item) => (
          <li key={item.id}>
            <button type="button" data-testid={`overflow-${item.id}`} onClick={item.onClick}>
              {item.label as string}
            </button>
          </li>
        ))}
      </ul>
      {verbs.surface}
    </>
  );
}

function renderOverflow(props: { endpoint?: string; model?: string } = {}) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <OverflowHarness endpoint="letibot" model="session@box1" {...props} />
    </QueryClientProvider>,
  );
}

describe("the header overflow's verbs", () => {
  it('offers every verb as its own item', async () => {
    renderOverflow();
    const items = await screen.findAllByTestId(/^overflow-header-verb-/);
    expect(items.map((item) => item.textContent)).toEqual([
      '/compact',
      '/model [model]',
      '/effort [off|low|medium|high|max]',
      '/notify <text>',
    ]);
  });

  it('runs the verb its item names and shows the answer', async () => {
    renderOverflow();
    fireEvent.click(await screen.findByTestId('overflow-header-verb-notify'));
    const args = await screen.findByTestId('letibot-verb-args');
    fireEvent.change(args, { target: { value: 'the build is green' } });
    fireEvent.click(screen.getByTestId('letibot-verb-run-button'));
    await waitFor(() =>
      expect(mockPost).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ line: '/notify the build is green' }),
      ),
    );
    expect(await screen.findByTestId('letibot-verb-result')).toHaveTextContent('done');
  });

  it('offers nothing for a chat that is not a letibot session', () => {
    renderOverflow({ endpoint: 'gpt-4', model: 'gpt-4o' });
    expect(screen.queryByTestId(/^overflow-header-verb-/)).toBeNull();
    expect(mockGet).not.toHaveBeenCalled();
  });
});
