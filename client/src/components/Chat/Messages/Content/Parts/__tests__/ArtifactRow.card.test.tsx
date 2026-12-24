import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import ArtifactRow from '../ArtifactRow';
import { artifactRowKind } from '~/utils/artifacts';

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
}));

const htmlKind = artifactRowKind({
  id: 'a1',
  type: 'text/html',
  title: 'Radiator upsizing calculator',
} as Parameters<typeof artifactRowKind>[0]);

describe('ArtifactRow card variant', () => {
  it('draws a card that names the artifact, its format and what opening it does', () => {
    const onOpen = jest.fn();
    render(
      <ArtifactRow
        title="Radiator upsizing calculator"
        kind={htmlKind}
        isSelected={false}
        onOpen={onOpen}
        artifactId="a1"
        variant="card"
      />,
    );
    const card = screen.getByRole('button');
    expect(card).toHaveAttribute('data-artifact-card');
    expect(card).toHaveAttribute('data-artifact-trigger', 'a1');
    expect(card).toHaveAttribute('aria-expanded', 'false');
    expect(card).toHaveTextContent('Radiator upsizing calculator');
    expect(card).toHaveTextContent('com_ui_open_artifact');
    expect(card).toHaveAccessibleName(/Radiator upsizing calculator.*com_ui_artifact_renders/);
    fireEvent.click(card);
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it('keeps the tool row by default', () => {
    render(<ArtifactRow title="out.html" kind={htmlKind} isSelected={false} onOpen={jest.fn()} />);
    expect(screen.getByRole('button')).not.toHaveAttribute('data-artifact-card');
  });
});
