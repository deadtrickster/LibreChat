import React from 'react';
import { render, screen } from '@testing-library/react';
import RoomFiles from '../Rooms/Files';

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string, values?: Record<string, string>) =>
    values?.name ? `${key}:${values.name}` : key,
}));

describe('room files', () => {
  test('a text file is a chip with its name and size, never a picture', () => {
    render(
      <RoomFiles
        endpoint="letibot"
        files={[{ id: 'a'.repeat(64), mime: 'text/plain', name: 'page.txt', bytes: 2048 }]}
      />,
    );
    const chip = screen.getByTestId('letibot-room-filechip');
    expect(chip).toHaveAttribute('data-mime', 'text/plain');
    expect(screen.getByTestId('letibot-room-filechip-name')).toHaveTextContent('page.txt');
    expect(screen.getByTestId('letibot-room-filechip-size')).toHaveTextContent('2.0 KB');
    expect(chip).toHaveAccessibleName('com_ui_letibot_rooms_filechip_open:page.txt');
    expect(document.querySelector('img')).toBeNull();
  });

  test('another kind of file is offered as a download', () => {
    render(
      <RoomFiles
        endpoint="letibot"
        files={[{ id: 'b'.repeat(64), mime: 'application/pdf', name: 'r.pdf', bytes: 10 }]}
      />,
    );
    expect(screen.getByTestId('letibot-room-filechip')).toHaveAccessibleName(
      'com_ui_letibot_rooms_file_download:r.pdf',
    );
  });
});
