/**
 * The model's proposal card under its reply: it asks for an answer while the proposal is open,
 * and once answered says how, without the request to accept or reject.
 */
import React from 'react';
import { render, screen } from '@testing-library/react';
import type { ImageHistory } from 'librechat-data-provider';
import { ImageEditCards } from '../image/ImageEditCard';

let mockHistory: Record<string, ImageHistory> = {};

jest.mock('../image/data', () => ({
  useImageVersions: () => ({ data: mockHistory }),
  useStoredImage: () => undefined,
}));

jest.mock(
  '~/hooks/useLocalize',
  () => () => (key: string, args?: Record<string, unknown>) =>
    args ? `${key}:${Object.values(args).join(',')}` : key,
);

const content = [
  {
    type: 'tool_call',
    tool_call: {
      name: 'selection_edit',
      args: JSON.stringify({ target: 'image:pic' }),
      output: JSON.stringify({
        ok: true,
        type: 'image',
        picture: 'image:pic',
        from: 1,
        proposal: 'p1',
        state: 'proposed',
      }),
    },
  },
];

const proposal = (state: 'proposed' | 'accepted' | 'rejected', version?: number) => ({
  'image:pic': {
    versions: [{ version: 1, sha: 'a', w: 4, h: 3 }],
    proposals: [{ id: 'p1', base_version: 1, sha: 'b', w: 4, h: 3, state, version }],
  } as unknown as ImageHistory,
});

const renderCard = () => render(<ImageEditCards conversationId="c1" content={content as never} />);

test('an open proposal asks to be answered on the picture', () => {
  mockHistory = proposal('proposed');
  renderCard();
  expect(screen.getByTestId('selection-edit-picture')).not.toHaveAttribute('data-state');
  expect(screen.getByText('com_ui_image_edit_result_review')).toBeInTheDocument();
});

test('an accepted proposal says so and stops asking', () => {
  mockHistory = proposal('accepted', 2);
  renderCard();
  expect(screen.getByTestId('selection-edit-picture')).toHaveAttribute('data-state', 'accepted');
  expect(screen.getAllByText('com_ui_image_edit_result_accepted:1,2').length).toBeGreaterThan(0);
  expect(screen.queryByText('com_ui_image_edit_result_review')).toBeNull();
});

test('a rejected proposal says so and stops asking', () => {
  mockHistory = proposal('rejected');
  renderCard();
  expect(screen.getByTestId('selection-edit-picture')).toHaveAttribute('data-state', 'rejected');
  expect(screen.queryByText('com_ui_image_edit_result_review')).toBeNull();
});
