import { useAtom } from 'jotai';
import { useRecoilValue } from 'recoil';
import { Slider, InputNumber } from '@librechat/client';
import { decibelValueAtom } from '~/store/speech';
import Row from '~/components/Nav/Settings/Row';
import { useLocalize } from '~/hooks';
import store from '~/store';

export default function DecibelSelector() {
  const localize = useLocalize();
  const speechToText = useRecoilValue(store.speechToText);
  const [decibelValue, setDecibelValue] = useAtom(decibelValueAtom);
  const value = decibelValue ?? -45;

  return (
    <Row
      id="decibel-selector-label"
      label={localize('com_nav_db_sensitivity')}
      info={localize('com_nav_info_slider_default', { 0: '-45 dB' })}
      /* A finger gets a 40px box up to the tablet width; the track and thumb keep their size. */
      slider={
        <Slider
          value={[value]}
          onValueChange={(next) => setDecibelValue(next[0])}
          onDoubleClick={() => setDecibelValue(-45)}
          min={-100}
          max={-30}
          step={1}
          disabled={!speechToText}
          aria-labelledby="decibel-selector-label"
          className="max-lg:h-10"
        />
      }
    >
      <InputNumber
        value={decibelValue}
        disabled={!speechToText}
        onChange={(next) => {
          /* Empty or a lone minus sign: storing a stand-in would overwrite what is being typed. */
          if (next !== null) {
            setDecibelValue(Number(next));
          }
        }}
        min={-100}
        max={-30}
        aria-labelledby="decibel-selector-label"
        variant="option"
        className="w-12 max-lg:max-h-none max-lg:[&_.rc-input-number-input]:h-10"
      />
    </Row>
  );
}
