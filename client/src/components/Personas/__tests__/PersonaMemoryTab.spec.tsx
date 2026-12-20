import React from 'react';
import '@testing-library/jest-dom/extend-expect';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within, waitFor, fireEvent } from '@testing-library/react';
import type { MemoryGroup } from '~/data-provider/PersonaMemory';
import PersonaMemoryTab from '../PersonaMemoryTab';

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
}));

let mockGroups: MemoryGroup[] = [];
const mockGet = jest.fn(async (_personaId: string) => ({ groups: mockGroups }));
const mockDelete = jest.fn(async (_persona: string, factId: string) => {
  mockGroups = mockGroups
    .map((g) => ({ ...g, facts: g.facts.filter((f) => f.id !== factId) }))
    .filter((g) => g.facts.length);
  return { deleted: factId };
});
jest.mock('~/data-provider/PersonaMemory/service', () => ({
  getPersonaMemory: (personaId: string) => mockGet(personaId),
  deletePersonaMemoryFact: (personaId: string, factId: string) => mockDelete(personaId, factId),
}));

const fact = (id: string, text: string) => ({
  type: 'fact' as const,
  id,
  text,
  kind: 'fact' as const,
  confidence: 0.7,
  importance: 5,
  createdAt: '',
  updatedAt: '',
  validFrom: '2026-12-01T10:00:00.000Z',
  validTo: null,
  expiredAt: null,
  about: [],
  saidBy: [{ id: 'u1', kind: 'user' as const, name: 'Ilya' }],
  source: null,
});

function renderTab() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <PersonaMemoryTab personaId="p1" />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  mockGroups = [
    {
      person: { id: 'u2', kind: 'user', name: 'Mark' },
      facts: [fact('f1', 'Mark plays bass'), fact('f2', 'Mark is 13')],
    },
    { person: null, facts: [fact('f3', 'The city never sleeps')] },
  ];
});

describe('PersonaMemoryTab', () => {
  test('renders facts grouped by person', async () => {
    renderTab();
    const mark = await screen.findByRole('list', { name: 'Mark' });
    expect(within(mark).getAllByRole('listitem')).toHaveLength(2);
    const general = screen.getByRole('list', { name: 'com_ui_persona_memory_general' });
    expect(within(general).getByText('The city never sleeps')).toBeInTheDocument();
    expect(within(mark).getAllByText('fact · Ilya · 2026-12-01')).toHaveLength(2);
    expect(mockGet).toHaveBeenCalledWith('p1');
  });

  test('deletes a fact and refreshes', async () => {
    renderTab();
    fireEvent.click(await screen.findByRole('button', { name: 'com_ui_delete: Mark is 13' }));
    await waitFor(() => expect(screen.queryByText('Mark is 13')).not.toBeInTheDocument());
    expect(mockDelete).toHaveBeenCalledWith('p1', 'f2');
    expect(screen.getByText('Mark plays bass')).toBeInTheDocument();
  });

  test('empty memory', async () => {
    mockGroups = [];
    renderTab();
    expect(await screen.findByText('com_ui_persona_memory_empty')).toBeInTheDocument();
  });
});
