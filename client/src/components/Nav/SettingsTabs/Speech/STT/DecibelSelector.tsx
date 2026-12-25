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
    <div className="flex items-center justify-between">
      {/* Wrapping whole: squeezed beside the slider on a phone, the hint broke as `(default.` */}
      <div className="flex flex-wrap items-center gap-x-2">
        <div id="decibel-selector-label">{localize('com_nav_db_sensitivity')}</div>
        <small className="high-contrast:opacity-100 whitespace-nowrap opacity-40">
          ({localize('com_endpoint_default_with_num', { 0: '-45' })})
        </small>
      </div>
      <div className="flex items-center justify-between">
        <Slider
          value={[value]}
          onValueChange={(next) => setDecibelValue(next[0])}
          onDoubleClick={() => setDecibelValue(-45)}
          min={-100}
          max={-30}
          step={1}
          disabled={!speechToText}
          aria-labelledby="decibel-selector-label"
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
        className="w-12"
      />
    </Row>
  );
}
