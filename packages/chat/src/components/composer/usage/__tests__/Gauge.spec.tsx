/**
 * @jest-environment jsdom
 */
import { render } from '@testing-library/react';
import Gauge from '../Gauge';

function wedge(percent: number, indeterminate = false): string | null {
  const { container } = render(<Gauge percent={percent} indeterminate={indeterminate} />);
  return (
    container.querySelector('[data-testid="gauge-share"]')?.getAttribute('stroke-dasharray') ??
    null
  );
}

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

  it('holds the wedge still while the figure moves within one percent', () => {
    const drawn = wedge(40);
    expect(wedge(39.6)).toBe(drawn);
    expect(wedge(40.4)).toBe(drawn);
    expect(wedge(41)).not.toBe(drawn);
  });

  it('draws the first percent for any usage', () => {
    expect(wedge(0.2)).toBe(wedge(1));
  });

  it('keeps the tone on the exact figure, not the drawn one', () => {
    const { container } = render(<Gauge percent={75.4} indeterminate={false} />);
    expect(container.querySelector('[data-testid="gauge-share"]')).toHaveClass(
      'stroke-status-warning',
    );
  });

  it('marks the wedge for explicit stroke transitions instead of transition-all', () => {
    const { container } = render(<Gauge percent={50} indeterminate={false} />);
    const fill = container.querySelector('[data-testid="gauge-share"]');
    expect(fill).toHaveAttribute('data-usage-gauge-fill');
    expect(fill).not.toHaveClass('transition-all');
  });
});
