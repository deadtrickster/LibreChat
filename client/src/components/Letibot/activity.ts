const ACTIVITY_UNITS: Array<[Intl.RelativeTimeFormatUnit, number]> = [
  ['year', 31536e6],
  ['month', 2592e6],
  ['week', 6048e5],
  ['day', 864e5],
  ['hour', 36e5],
  ['minute', 6e4],
];

/** head-api reports an epoch, the row says when: "5m ago" reads, a timestamp does not. */
export function relativeActivity(atMs: number, locale: string): string {
  const delta = atMs - Date.now();
  const format = new Intl.RelativeTimeFormat(locale, { numeric: 'auto', style: 'narrow' });
  for (const [unit, unitMs] of ACTIVITY_UNITS) {
    if (Math.abs(delta) >= unitMs) {
      return format.format(Math.round(delta / unitMs), unit);
    }
  }
  return format.format(Math.round(delta / 1000), 'second');
}
