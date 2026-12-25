import { useState } from 'react';
import type { KeyboardEvent, MouseEvent, ReactNode } from 'react';
import { Notice, isTranscriptNote } from '@librechat/chat/components';
import type { NoticeProps } from '@librechat/chat/components';
import { pathPieces, shortPath, shortenPaths } from './diffHighlight';
import { useDiffWorkspace } from './DiffWorkspace';

/**
 * A path in a note: shortened, the whole path on a tap and in its title. An inline span, so its
 * padding makes a phone-sized target without moving the lines around it.
 */
function NotePath({ path, short }: { path: string; short: string }) {
  const [whole, setWhole] = useState(false);
  // A path sits in the note's summary when it is open: a tap shows the path, never folds the note.
  const toggle = (event: MouseEvent | KeyboardEvent) => {
    event.preventDefault();
    event.stopPropagation();
    setWhole((value) => !value);
  };
  return (
    <span
      role="button"
      tabIndex={0}
      title={path}
      aria-expanded={whole}
      onClick={toggle}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          toggle(event);
        }
      }}
      data-testid="notice-path"
      className="text-text-primary hover:bg-surface-hover focus-visible:ring-text-primary rounded-sm py-3 font-mono break-all focus-visible:ring-2 focus-visible:outline-hidden"
    >
      {whole ? path : short}
    </span>
  );
}

const TICKS = /`([^`\n]+)`/g;

/** Words between backticks as code, the backticks themselves not shown. */
function withCode(text: string, key: number) {
  const out: ReactNode[] = [];
  let at = 0;
  for (const match of text.matchAll(TICKS)) {
    const start = match.index ?? 0;
    if (start > at) {
      out.push(text.slice(at, start));
    }
    out.push(
      <code key={`${key}-${start}`} className="font-mono">
        {match[1]}
      </code>,
    );
    at = start + match[0].length;
  }
  if (at < text.length) {
    out.push(text.slice(at));
  }
  return <span key={key}>{out}</span>;
}

/**
 * A notice in a chat's history. A harness note names its paths as the diff card headers do,
 * relative to the session's worktree or cut to their parent and name, and a tap shows one whole.
 */
export default function LetibotNotice(props: NoticeProps) {
  const workspace = useDiffWorkspace();
  if (!isTranscriptNote(props.kind) || props.placement !== 'inline') {
    return <Notice {...props} />;
  }
  const short = shortenPaths(props.text, workspace).replace(TICKS, '$1');
  const renderText = (text: string) =>
    pathPieces(text).map((piece, i) =>
      piece.path ? (
        <NotePath key={i} path={piece.text} short={shortPath(piece.text, workspace)} />
      ) : (
        withCode(piece.text, i)
      ),
    );
  // Handles and box names keep the letters they were typed with (no Inter `x` alternate).
  return (
    <div className="letibot-ident">
      <Notice {...props} shortText={short} renderText={renderText} />
    </div>
  );
}
