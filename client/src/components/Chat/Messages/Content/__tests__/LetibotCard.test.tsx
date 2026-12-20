import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { ChatContext } from '~/Providers/ChatContext';
import LetibotCard, { parseLetibotCard } from '../LetibotCard';

const QUESTION_CARD = `**The session asks a question**
which database should the migration target?
_the schema depends on it_
1. postgres
2. sqlite

Reply with an option number or its label, or reply in your own words (Reply…).
`;

const PERMISSION_CARD = `**The session needs permission**
\`write\` wants write access to \`out.txt\`
1. Allow this one
2. Always allow \`out.txt\` _(shown; only answerable from a TUI head)_
3. Deny

Reply with an option number or its label.
`;

function withChat(ui: React.ReactNode, ask: jest.Mock) {
  return render(<ChatContext.Provider value={{ ask } as never}>{ui}</ChatContext.Provider>);
}

describe('letibot card buttons', () => {
  test('parses the numbered options of a question and a permission card', () => {
    const q = parseLetibotCard(QUESTION_CARD);
    expect(q).toEqual({
      kind: 'question',
      options: [
        { number: 1, label: 'postgres', disabled: false },
        { number: 2, label: 'sqlite', disabled: false },
      ],
    });
    const p = parseLetibotCard(PERMISSION_CARD);
    expect(p?.kind).toBe('permission');
    expect(p?.options.map((o) => [o.number, o.disabled])).toEqual([
      [1, false],
      [2, true],
      [3, false],
    ]);
    expect(parseLetibotCard('just a reply')).toBeNull();
  });

  test('a click answers with the option number the API takes', () => {
    const ask = jest.fn();
    withChat(<LetibotCard text={QUESTION_CARD} />, ask);
    fireEvent.click(screen.getByRole('button', { name: 'sqlite' }));
    expect(ask).toHaveBeenCalledWith({ text: '2' });
  });

  test('allow_always is shown disabled and cannot be clicked', () => {
    const ask = jest.fn();
    withChat(<LetibotCard text={PERMISSION_CARD} />, ask);
    const always = screen.getByRole('button', { name: /Always allow/ });
    expect(always).toBeDisabled();
    fireEvent.click(always);
    expect(ask).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Deny' }));
    expect(ask).toHaveBeenCalledWith({ text: '3' });
  });

  test('a card answered elsewhere shows its options disabled', () => {
    const ask = jest.fn();
    const answered = `${QUESTION_CARD}\n_(answered in a terminal head)_\n`;
    withChat(<LetibotCard text={answered} />, ask);
    const postgres = screen.getByRole('button', { name: 'postgres' });
    expect(postgres).toBeDisabled();
    fireEvent.click(postgres);
    expect(ask).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'sqlite' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: /TUI head only/ })).toBeNull();
  });
});
