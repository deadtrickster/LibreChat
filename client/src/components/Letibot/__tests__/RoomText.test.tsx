import React from 'react';
import { render, screen } from '@testing-library/react';
import RoomText from '../Rooms/Text';
import { splitRoomText } from '../Rooms/links';

describe('the address parser', () => {
  test('a line with no address is one text part', () => {
    expect(splitRoomText('the gate is green')).toEqual([
      { kind: 'text', value: 'the gate is green' },
    ]);
  });

  test('an address is its own part, with the text around it kept', () => {
    expect(splitRoomText('see https://example.test/build for the log')).toEqual([
      { kind: 'text', value: 'see ' },
      { kind: 'link', value: 'https://example.test/build' },
      { kind: 'text', value: ' for the log' },
    ]);
  });

  test('the punctuation that ended the sentence is not part of the address', () => {
    const parts = splitRoomText('read https://example.test/a, then https://example.test/b!');
    expect(parts.filter((p) => p.kind === 'link')).toEqual([
      { kind: 'link', value: 'https://example.test/a' },
      { kind: 'link', value: 'https://example.test/b' },
    ]);
    expect(parts[2]).toEqual({ kind: 'text', value: ', then ' });
  });

  test('a bracket the address opened itself belongs to the address', () => {
    expect(
      splitRoomText('https://example.test/Foo_(bar) and (see https://example.test/x)'),
    ).toEqual([
      { kind: 'link', value: 'https://example.test/Foo_(bar)' },
      { kind: 'text', value: ' and (see ' },
      { kind: 'link', value: 'https://example.test/x' },
      { kind: 'text', value: ')' },
    ]);
  });

  test('only http and https are addresses: a script address stays the text it was said as', () => {
    const parts = splitRoomText('javascript:alert(1) //example.test www.example.test');
    expect(parts.every((part) => part.kind === 'text')).toBe(true);
  });

  test('an empty line has no parts at all', () => {
    expect(splitRoomText('')).toEqual([]);
  });
});

describe('a room line', () => {
  test('an address becomes a link that opens elsewhere and tells the target nothing', () => {
    render(<RoomText text="see https://example.test/build" />);
    const link = screen.getByRole('link', { name: 'https://example.test/build' });
    expect(link).toHaveAttribute('href', 'https://example.test/build');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer nofollow');
  });

  test('a line that is markup is read as markup, not run as any', () => {
    const { container } = render(
      <RoomText text='<img src=x onerror="alert(1)"> https://example.test' />,
    );
    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).toContain('<img src=x onerror="alert(1)">');
    expect(container.querySelectorAll('a')).toHaveLength(1);
  });

  test('a line of nothing but text holds no anchor', () => {
    const { container } = render(<RoomText text="nothing to click here" />);
    expect(container.querySelectorAll('a')).toHaveLength(0);
    expect(screen.getByText('nothing to click here')).toBeInTheDocument();
  });
});
