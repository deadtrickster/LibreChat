import { useMemo } from 'react';
import { useAtomValue } from 'jotai';
import { ContentParts as ChatContentParts } from '@librechat/chat/components';
import type { TMessageContentParts } from 'librechat-data-provider';
import type { ContentPartsProps, ContentPartsSlots } from '@librechat/chat/components';
import { useSubagentAttachmentCallsQueries } from '~/data-provider';
import { useMCPAppsPolicy } from '~/Providers/MCPAppsPolicyContext';
import { MCPAppViews } from '~/components/MCPUIResource';
import WorkspaceChanges from './Parts/WorkspaceChanges';
import EditContentParts from './EditContentParts';
import Sources from '~/components/Web/Sources';
import { useColumnBranch } from './branch';
import { renderers } from './Part';
import {
  backgroundItems,
  backgroundPartRuns,
  isNoteLine,
  relaysAnnouncement,
  runFollows,
} from './backgroundParts';
import { ImageEditCards } from '~/selection/image/ImageEditCard';
import { SelectionEditEchoes } from '~/selection/SelectionEditEcho';
import { letibotAnnouncementsAtom } from '~/components/Letibot/state';
import { FileDiffRevealProvider } from './Parts/FileDiff';
import BackgroundGroup from './BackgroundGroup';
import StreamWaitLine from './StreamWaitLine';

type Folding = NonNullable<ReturnType<NonNullable<ContentPartsSlots['useFolding']>>>;
type Parts = Array<TMessageContentParts | undefined> | undefined;

/** Background turns (harness notes and the no-op answers to them) fold into one line, and a room
 *  line relaying the pinned announcement is left to the banner at the top. */
function useLetibotFolding(): Folding {
  const announced = useAtomValue(letibotAnnouncementsAtom);
  return useMemo<Folding>(
    () => ({
      hides:
        announced.length === 0
          ? undefined
          : (part) => relaysAnnouncement(part as TMessageContentParts, announced),
      runs: (parts) => backgroundPartRuns(parts as Array<TMessageContentParts | null>),
      isNoteLine: (part) => isNoteLine(part as TMessageContentParts),
      renderRun: ({ parts, previous, afterNote }) => (
        <BackgroundGroup
          items={backgroundItems(parts as Array<TMessageContentParts | null>)}
          after={runFollows(previous as TMessageContentParts | null | undefined, afterNote)}
        />
      ),
    }),
    [announced],
  );
}

/**
 * What this app adds to the chat package's content renderer: its own part cards, embedded MCP
 * Apps, the workspace changes row, the message editor, search sources, the branch a column's
 * header offers and the query for files a subagent's stored transcript owns. One object for the
 * life of the app, as the renderer requires.
 */
export const contentSlots: ContentPartsSlots = {
  renderers,
  renderAppViews: (attachments) => <MCPAppViews attachments={attachments} />,
  renderApp: (resource, ordinal) => <MCPAppViews resources={[resource]} ordinalStart={ordinal} />,
  useAppsEnabled: () => useMCPAppsPolicy().enabled,
  renderWorkspaceChanges: (changes) => <WorkspaceChanges attachments={changes} />,
  renderEdit: (props) => <EditContentParts {...props} />,
  renderSources: (props) => <Sources {...props} />,
  useColumnBranch,
  useSubagentAttachmentCalls: useSubagentAttachmentCallsQueries,
  useFolding: useLetibotFolding,
  renderAround: (props, body) => (
    <>
      {/* Tool rows inside a folded phase never mount; an edit still moves its diagram. */}
      <SelectionEditEchoes content={props.content as Parts} conversationId={props.conversationId} />
      <FileDiffRevealProvider>{body}</FileDiffRevealProvider>
      {/* A picture edit lands on the picture, often far up the chat: the reply shows it too. */}
      {!props.edit && (
        <ImageEditCards content={props.content as Parts} conversationId={props.conversationId} />
      )}
      {!props.edit &&
        !props.isCreatedByUser &&
        props.isSubmitting &&
        props.isLatestMessage === true && <StreamWaitLine content={props.content as Parts} />}
    </>
  ),
};

/** The package's renderer with this app's slots, for the surfaces that draw it directly. */
export default function ContentParts(props: Omit<ContentPartsProps, 'slots'>) {
  return <ChatContentParts {...props} slots={contentSlots} />;
}
