import { useRecoilValue } from 'recoil';
import { Constants } from 'librechat-data-provider';
import { PlusCircle } from 'lucide-react';
import { Button, TooltipAnchor } from '@librechat/client';
import { useSocialEnabled } from '~/data-provider/Social';
import AddToChat from '~/components/Social/AddToChat';
import useMultiConvo from '~/hooks/Conversations/useMultiConvo';
import { useLocalize } from '~/hooks';
import store from '~/store';

/** With social on, the "+" adds people and personas to the open chat; off, it is the
 *  multi-conversation entry it always was. */
function AddMultiConvo() {
  const localize = useLocalize();
  const { show, addConversation } = useMultiConvo();
  const socialEnabled = useSocialEnabled();
  const conversationId = useRecoilValue(store.conversationIdByIndex(0));

  if (socialEnabled) {
    if (!conversationId || conversationId === Constants.NEW_CONVO) {
      return null;
    }
    return <AddToChat conversationId={conversationId} />;
  }

  if (!show) {
    return null;
  }

  return (
    <TooltipAnchor
      description={localize('com_ui_add_multi_conversation')}
      render={
        <Button
          size="icon"
          className="size-9"
          variant="header-action"
          aria-label={localize('com_ui_add_multi_conversation')}
          onClick={addConversation}
          data-testid="add-multi-convo-button"
        >
          <PlusCircle className="icon-sm" aria-hidden="true" />
        </Button>
      }
    />
  );
}

export default AddMultiConvo;
