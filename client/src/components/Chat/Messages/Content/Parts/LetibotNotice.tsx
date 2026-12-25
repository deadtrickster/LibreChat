import { useState } from 'react';
import type { MouseEvent } from 'react';
import { Notice, isTranscriptNote } from '@librechat/chat/components';
import type { NoticeProps } from '@librechat/chat/components';
import { pathPieces, shortPath, shortenPaths } from './diffHighlight';
import { useDiffWorkspace } from './DiffWorkspace';

/** A path in a note: shortened, the whole path on a tap and in its title. */
function NotePath({ path, short }: { path: string; short: string }) {
  const [whole, setWhole] = useState(false);
  const toggle = (event: MouseEvent) => {
    // A path sits in the note's summary when it is open: a tap shows the path, never folds the note.
    event.preventDefault();
    event.stopPropagation();
    setWhole((value) => !value);
  };
  return (
    <button
      type="button"
      title={path}
      aria-expanded={whole}
      onClick={toggle}
      data-testid="notice-path"
      className="text-text-primary hover:bg-surface-hover rounded-sm font-mono break-all"
    >
      {whole ? path : short}
    </button>
  );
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
  const short = shortenPaths(props.text, workspace);
  const renderText = (text: string) =>
    pathPieces(text).map((piece, i) =>
      piece.path ? (
        <NotePath key={i} path={piece.text} short={shortPath(piece.text, workspace)} />
      ) : (
        <span key={i}>{piece.text}</span>
      ),
    );
  // Handles and box names keep the letters they were typed with (no Inter `x` alternate).
  return (
    <div className="letibot-ident">
      <Notice {...props} shortText={short} renderText={renderText} />
    </div>
  );
}
