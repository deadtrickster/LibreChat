import { useMemo, useState } from 'react';
import type { KeyboardEvent, MouseEvent, ReactNode } from 'react';
import { Notice, isTranscriptNote } from '@librechat/chat/components';
import type { NoticeProps } from '@librechat/chat/components';
import { pathPieces, shortPath, shortenPaths } from './diffHighlight';
import { useDiffWorkspace } from './DiffWorkspace';
import { useLetibotProjectsQuery } from '~/data-provider/Letibot/projects';
import type { LetibotProject } from '~/data-provider/Letibot/projects';
import useLetibotEndpoint from '~/hooks/Letibot/useLetibotEndpoint';

/** A seat's `(box/cc-<id>)` after its name in a room line: the name already says who. */
const SEAT_ID = /\s\((?:[\w.-]+\/)?(?:cc|s)-[0-9a-f][0-9a-f-]{5,}[^)]*\)/g;

export function withoutSeatIds(text: string): string {
  return text.replace(SEAT_ID, '');
}

/** `#project/<key> · from` as `#<project name> · from`, when a project has that key. */
export function friendlyRoomLabel(
  label: string | undefined,
  projects: readonly Pick<LetibotProject, 'name' | 'keys'>[],
): string | undefined {
  const match = label != null ? /^#project\/([^\s·]+)/.exec(label) : null;
  if (match == null || label == null) {
    return label;
  }
  const project = projects.find((p) => p.name === match[1] || (p.keys ?? []).includes(match[1]));
  return project ? `#${project.name}${label.slice(match[0].length)}` : label;
}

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

/** A note from a project room, named by its project once the project list has answered. */
function ProjectRoomNotice(props: NoticeProps & { label: string }) {
  const endpoint = useLetibotEndpoint();
  const { data } = useLetibotProjectsQuery(endpoint);
  const label = useMemo(
    () => friendlyRoomLabel(props.label, data?.projects ?? []),
    [props.label, data],
  );
  return <NoteView {...props} label={label} />;
}

/**
 * A notice in a chat's history. A harness note names its paths as the diff card headers do,
 * relative to the session's worktree or cut to their parent and name, and a tap shows one whole.
 */
export default function LetibotNotice(props: NoticeProps) {
  if (!isTranscriptNote(props.kind) || props.placement !== 'inline') {
    return <Notice {...props} />;
  }
  if (props.label != null && props.label.startsWith('#project/')) {
    return <ProjectRoomNotice {...props} label={props.label} />;
  }
  return <NoteView {...props} />;
}

function NoteView(props: NoticeProps) {
  const workspace = useDiffWorkspace();
  const text = withoutSeatIds(props.text);
  const short = shortenPaths(text, workspace).replace(TICKS, '$1');
  const renderText = (value: string) =>
    pathPieces(value).map((piece, i) =>
      piece.path ? (
        <NotePath key={i} path={piece.text} short={shortPath(piece.text, workspace)} />
      ) : (
        withCode(piece.text, i)
      ),
    );
  // Handles and box names keep the letters they were typed with (no Inter `x` alternate).
  return (
    /* Between two blocks of text a note line keeps a paragraph's gap on both sides. */
    <div className="letibot-ident [[data-message-text]+&]:pt-1.5" data-note-line="">
      <Notice
        {...props}
        text={text}
        fullText={props.fullText ?? (text !== props.text ? props.text : undefined)}
        shortText={short}
        renderText={renderText}
      />
    </div>
  );
}
