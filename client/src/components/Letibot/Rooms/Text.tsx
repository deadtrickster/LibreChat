import { Fragment } from 'react';
import { splitRoomText } from './links';

/**
 * A room line exactly as the room said it: plain text, with an `http` or `https` address made into
 * a link. Nothing here is HTML from the wire — a line that contains a tag shows the tag, and the
 * anchor's `href` only ever carries an address the address parser accepted.
 *
 * The link is padded rather than sized: a tap target has to reach 40x40 on a phone, and an inline
 * box can only reach that by padding, since a link that is a block of its own cannot wrap.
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
            className="text-text-primary decoration-border-medium px-2 py-3 break-words underline underline-offset-2"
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
