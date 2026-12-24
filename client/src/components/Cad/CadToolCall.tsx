import { useMemo } from 'react';
import { ToolCall } from '@librechat/chat/components';
import type { TAttachment, TFile } from 'librechat-data-provider';
import type { PartMetadata } from 'librechat-data-provider';
import type { AgentToolCall } from '@librechat/chat/components';
import { useMessageContext } from '~/Providers';
import { isStlFile } from '~/utils/stl';
import { cadRenderLocation } from './cadToolResult';
import CadCard from './CadCard';

/**
 * A cad-mcp render result: the usual tool row, plus the first-party CAD card. The STL the render
 * also carries is what the card draws, so its attachment card is left out of the row.
 */
export default function CadToolCall({
  toolCall,
  toolCallId,
  stepId,
  attachments,
  isSubmitting,
  isLast,
  hideAttachments,
  onToolExpand,
}: {
  toolCall: AgentToolCall;
  toolCallId?: string;
  stepId?: string;
  attachments?: TAttachment[];
  isSubmitting: boolean;
  isLast?: boolean;
  hideAttachments?: boolean;
  onToolExpand?: () => void;
  auth?: string;
}) {
  const { conversationId } = useMessageContext();
  const location = cadRenderLocation(toolCall.name, toolCall.output);
  const shownAttachments = useMemo(
    () => (attachments ?? []).filter((attachment) => !isStlFile(attachment as Partial<TFile>)),
    [attachments],
  );
  return (
    <div data-testid="cad-tool-call" className="flex w-full min-w-0 flex-col">
      <ToolCall
        initialProgress={0.1}
        isSubmitting={isSubmitting}
        args={toolCall.args ?? ''}
        name={toolCall.name ?? ''}
        output={toolCall.output ?? ''}
        stepId={stepId}
        toolCallId={toolCallId}
        runStepStatus={
          (toolCall as unknown as { runStepStatus?: PartMetadata['runStepStatus'] }).runStepStatus
        }
        isLast={isLast}
        attachments={shownAttachments}
        hideAttachments={hideAttachments}
        onExpand={onToolExpand}
      />
      {location && (
        <CadCard
          modelId={location.modelId}
          version={location.version}
          conversationId={conversationId}
        />
      )}
    </div>
  );
}
