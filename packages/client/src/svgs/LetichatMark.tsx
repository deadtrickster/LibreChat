import type { ReactElement, SVGProps } from 'react';

/** The letichat mark in one colour, drawn in `currentColor`: the glyph is a hole in the bubble. */
export default function LetichatMark({
  size,
  strokeWidth: _strokeWidth,
  ...props
}: SVGProps<SVGSVGElement> & { size?: number | string }): ReactElement {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 64 64"
      width={size ?? 24}
      height={size ?? 24}
      fill="currentColor"
      data-testid="letichat-mark"
      {...props}
    >
      <path
        fillRule="evenodd"
        d="M18 4h28a14 14 0 0 1 14 14v20a14 14 0 0 1-14 14H26l-12 9v-9.6A14 14 0 0 1 4 38V18A14 14 0 0 1 18 4zM17 13h30v7H35.5v14H47v7H28.5V20H17z"
      />
    </svg>
  );
}
