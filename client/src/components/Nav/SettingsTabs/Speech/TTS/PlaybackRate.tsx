import { Slider, InputNumber } from '@librechat/client';
import { useRecoilState, useRecoilValue } from 'recoil';
import Row from '~/components/Nav/Settings/Row';
import { useLocalize } from '~/hooks';
import store from '~/store';

export default function PlaybackRate() {
  const localize = useLocalize();
  const textToSpeech = useRecoilValue(store.textToSpeech);
  const [playbackRate, setPlaybackRate] = useRecoilState(store.playbackRate);
  const value = playbackRate ?? 1;

  return (
    <div className="flex items-center justify-between">
      {/* Wrapping whole, like the decibel row's: on a phone the slider's row is too narrow for the hint beside
       * the label, and it broke in two short lines there. */}
      <div className="flex flex-wrap items-center gap-x-2">
        <div id="playback-rate-label">{localize('com_nav_playback_rate')}</div>
        <small className="high-contrast:opacity-100 whitespace-nowrap opacity-40">
          ({localize('com_endpoint_default_with_num', { 0: '1' })})
        </small>
      </div>
      {/* The slider's root was 16 px and the field 23 px tall, as the decibel row's were: both boxes grow
       * to 40 up to the tablet width; the track and the thumb keep their size. */}
      <div className="flex items-center justify-between">
        <Slider
          value={[value]}
          onValueChange={(next) => setPlaybackRate(next[0])}
          onDoubleClick={() => setPlaybackRate(null)}
          min={0.1}
          max={2}
          step={0.1}
          className="ms-4 flex h-4 w-24 max-lg:h-10"
          disabled={!textToSpeech}
          aria-labelledby="playback-rate-label"
        />
        <div className="w-2" />
        <InputNumber
          value={playbackRate ?? 1}
          disabled={!textToSpeech}
          onChange={(value) => setPlaybackRate(value ? value[0] : 0)}
          min={0.1}
          max={2}
          aria-labelledby="playback-rate-label"
          variant="option"
          className="w-12 max-lg:max-h-none max-lg:[&_.rc-input-number-input]:h-10"
        />
      </div>
    </div>
  );
}
