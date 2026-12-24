import { Fragment } from 'react';
import { splitRoomText } from './links';

/**
 * A room line exactly as the room said it: plain text, with an `http` or `https` address made into
 * a link. Nothing here is HTML from the wire — a line that contains a tag shows the tag, and the
 * anchor's `href` only ever carries an address the address parser accepted.
 *
 * The link is padded top and bottom only: the padding grows the tap target without moving a line,
 * and padding at the sides would open gaps in the sentence around it.
 */
export default function RoomText({ text }: { text: string }) {
  return (
    <>
      {splitRoomText(text).map((part, index) =>
        part.kind === 'link' ? (
          <a
            key={`${part.value}-${index}`}
            href={part.value}
            target="_blank"
            rel="noopener noreferrer nofollow"
            className="text-text-primary decoration-border-medium py-3 break-words underline underline-offset-2"
          >
            {part.value}
          </a>
        ) : (
          <Fragment key={`text-${index}`}>{part.value}</Fragment>
        ),
      )}
    </>
  );
}
