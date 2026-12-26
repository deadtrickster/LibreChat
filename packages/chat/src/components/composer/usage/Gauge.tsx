export type GaugeTone = 'normal' | 'warning' | 'danger';

const SIZE = 20;
const STROKE_WIDTH = 2.5;
const RADIUS = (SIZE - STROKE_WIDTH) / 2;

export interface GaugeProps {
  /** 0 to 100, clamped by the caller */
  percent: number;
  /** Max context unknown: render an empty track only */
  indeterminate: boolean;
  /** A tone the caller already classified (the balance's), in place of the context thresholds */
  tone?: GaugeTone;
}

function getStrokeClass(percent: number, indeterminate: boolean, tone?: GaugeTone): string {
  if (indeterminate) {
    return 'stroke-text-secondary';
  }
  if (tone === 'danger') {
    return 'stroke-status-error';
  }
  if (tone === 'warning') {
    return 'stroke-status-warning';
  }
  if (tone === 'normal') {
    return 'stroke-text-secondary';
  }
  if (percent > 90) {
    return 'stroke-status-error';
  }
  if (percent > 75) {
    return 'stroke-status-warning';
  }
  return 'stroke-text-secondary';
}

/**
 * The share is drawn in whole percents, the figure its label announces. A live run moves the
 * figure by a fraction of a percent several times a second, and each new dash starts a
 * transition the browser runs on the main thread: drawing every fraction repaints at the
 * display's rate for as long as the reply streams. Any usage at all still draws its first
 * percent, so a gauge is never empty with tokens in it.
 */
function drawnPercent(percent: number): number {
  return percent > 0 ? Math.max(1, Math.round(percent)) : 0;
}

/** The used share is drawn as a wedge inside the track: a thin arc on a ring reads as a loading
 *  spinner, and a nearly empty context then looked like a turn still running. */
const PIE_RADIUS = RADIUS / 2 - 0.5;
const PIE_CIRCUMFERENCE = 2 * Math.PI * PIE_RADIUS;

export default function Gauge({ percent, indeterminate, tone }: GaugeProps): React.JSX.Element {
  const share = Math.min(drawnPercent(percent), 100) / 100;

  return (
    <svg
      width={SIZE}
      height={SIZE}
      viewBox={`0 0 ${SIZE} ${SIZE}`}
      className="size-5 -rotate-90"
      aria-hidden="true"
      focusable="false"
      data-gauge={indeterminate ? 'unknown' : 'share'}
    >
      <circle
        cx={SIZE / 2}
        cy={SIZE / 2}
        r={RADIUS}
        fill="transparent"
        strokeWidth={STROKE_WIDTH / 2}
        className="stroke-border-heavy"
        strokeDasharray={indeterminate ? '2 4' : undefined}
      />
      {!indeterminate && share > 0 && (
        <circle
          cx={SIZE / 2}
          cy={SIZE / 2}
          r={PIE_RADIUS}
          fill="transparent"
          strokeWidth={PIE_RADIUS * 2}
          strokeDasharray={`${share * PIE_CIRCUMFERENCE} ${PIE_CIRCUMFERENCE}`}
          className={getStrokeClass(percent, indeterminate, tone)}
          data-testid="gauge-share"
          data-usage-gauge-fill
        />
      )}
    </svg>
  );
}
