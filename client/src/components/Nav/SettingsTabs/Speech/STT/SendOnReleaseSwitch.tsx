import { useRecoilState } from 'recoil';
import { Switch, InfoHoverCard, ESide } from '@librechat/client';
import { resolveSendOnRelease, useCoarsePointer } from '~/hooks/Input/pushToTalk';
import { useLocalize } from '~/hooks';
import store from '~/store';

/** Shows the device default until the user picks; a pick is then kept on every device. */
export default function SendOnReleaseSwitch() {
  const localize = useLocalize();
  const [saved, setSaved] = useRecoilState(store.sendOnRelease);
  const checked = resolveSendOnRelease(saved, useCoarsePointer());
  const labelId = 'SendOnRelease-label';

  return (
    <div className="flex items-center justify-between">
      <div className="flex items-center space-x-2">
        <div id={labelId}>{localize('com_nav_send_on_release')}</div>
        <InfoHoverCard side={ESide.Bottom} text={localize('com_nav_send_on_release_info')} />
      </div>
      <Switch
        id="SendOnRelease"
        checked={checked}
        onCheckedChange={(value: boolean) => setSaved(value)}
        className="ms-4"
        data-testid="SendOnRelease"
        aria-labelledby={labelId}
      />
    </div>
  );
}
