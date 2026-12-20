import { useRecoilValue } from 'recoil';
import ToggleSwitch from '../../ToggleSwitch';
import store from '~/store';

export default function PersonaAutoReadSwitch({
  onCheckedChange,
}: {
  onCheckedChange?: (value: boolean) => void;
}) {
  const textToSpeech = useRecoilValue(store.textToSpeech);
  return (
    <ToggleSwitch
      stateAtom={store.personaAutoRead}
      localizationKey={'com_nav_persona_auto_read' as const}
      switchId="PersonaAutoRead"
      onCheckedChange={onCheckedChange}
      disabled={!textToSpeech}
    />
  );
}
