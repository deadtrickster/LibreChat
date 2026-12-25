import React from 'react';
import { Slider, InputNumber } from '@librechat/client';
import { useRecoilState, useRecoilValue } from 'recoil';
import { useLocalize } from '~/hooks';
import store from '~/store';

export default function DecibelSelector() {
  const localize = useLocalize();
  const speechToText = useRecoilValue(store.speechToText);
  const [decibelValue, setDecibelValue] = useRecoilState(store.decibelValue);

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
          value={[decibelValue ?? -45]}
          onValueChange={(value) => setDecibelValue(value[0])}
          onDoubleClick={() => setDecibelValue(-45)}
          min={-100}
          max={-30}
          step={1}
          className="ms-4 flex h-4 w-24"
          disabled={!speechToText}
          aria-labelledby="decibel-selector-label"
        />
        <div className="w-2" />
        <InputNumber
          value={decibelValue}
          disabled={!speechToText}
          onChange={(value) => setDecibelValue(value ? value[0] : 0)}
          min={-100}
          max={-30}
          aria-labelledby="decibel-selector-label"
          variant="option"
          className="w-12"
        />
      </div>
    </div>
  );
}
