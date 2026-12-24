/**
 * @jest-environment jsdom
 */
import { render } from '@testing-library/react';
import Gauge from '../Gauge';

describe('Gauge', () => {
  it('draws the used share as a wedge, not a spinning arc', () => {
    const { container } = render(<Gauge percent={8} indeterminate={false} />);
    const svg = container.querySelector('svg');
    expect(svg).toHaveAttribute('data-gauge', 'share');
    expect(container.querySelector('[data-testid="gauge-share"]')).not.toBeNull();
    expect(container.innerHTML).not.toContain('animate-spin');
  });

  it('draws only a dashed track when the window is unknown', () => {
    const { container } = render(<Gauge percent={0} indeterminate />);
    expect(container.querySelector('svg')).toHaveAttribute('data-gauge', 'unknown');
    expect(container.querySelector('[data-testid="gauge-share"]')).toBeNull();
  });

  it('draws no wedge for an empty context', () => {
    const { container } = render(<Gauge percent={0} indeterminate={false} />);
    expect(container.querySelector('[data-testid="gauge-share"]')).toBeNull();
  });
});
