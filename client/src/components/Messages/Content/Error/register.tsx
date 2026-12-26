import { setAppErrorSlots } from '~/components/Chat/Messages/Content/Parts/slots';
import { SetKeyDialog } from '~/components/Input/SetKeyDialog';
import LetibotReplyRecovery from '~/components/Letibot/ReplyRecovery';
import AttachmentRecoveryActions from './recovery';
import FallbackSwitchActions from './fallback';
import ErrorFixActions from './actions';

/** Fills the parts host's error slots with this app's key dialog and recovery actions. The
 *  surfaces that draw errors load this module, so the host never imports either at boot. */
setAppErrorSlots({
  renderSetKeyDialog: (props) => <SetKeyDialog {...props} />,
  /* What can be done about the failure: re-attach files, switch to the fallback model, the fix a
     classified error names, and a letibot reply recovered from its session. */
  renderErrorActions: (props) => (
    <>
      <AttachmentRecoveryActions {...props} />
      <FallbackSwitchActions text={props.text} />
      <ErrorFixActions text={props.text} messageId={props.messageId} />
      <LetibotReplyRecovery messageId={props.messageId} />
    </>
  ),
});
