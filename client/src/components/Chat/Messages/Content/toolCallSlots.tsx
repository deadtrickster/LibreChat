import { setToolCallAttachments } from './toolCallAttachment';
import { MCPAppViews } from '~/components/MCPUIResource';
import { AttachmentGroup } from './Parts';

setToolCallAttachments((attachments) => (
  <>
    {/* One box around every attachment the call made, so the reflow gate measures the rows
        without the call's own toggle in the surface. */}
    <div data-testid="attachment-group">
      <AttachmentGroup attachments={attachments} />
    </div>
    <MCPAppViews attachments={attachments} />
  </>
));
