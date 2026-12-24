import { Notice, isTranscriptNote } from '@librechat/chat/components';
import type { NoticeProps } from '@librechat/chat/components';
import { shortenPaths } from './diffHighlight';
import { useDiffWorkspace } from './DiffWorkspace';

/**
 * A notice in a chat's history. A harness note names its paths as the diff card headers do,
 * relative to the session's worktree, and keeps the full text in its tooltip.
 */
export default function LetibotNotice(props: NoticeProps) {
  const workspace = useDiffWorkspace();
  if (!isTranscriptNote(props.kind) || props.placement !== 'inline') {
    return <Notice {...props} />;
  }
  const text = shortenPaths(props.text, workspace);
  return <Notice {...props} text={text} fullText={text !== props.text ? props.text : undefined} />;
}
