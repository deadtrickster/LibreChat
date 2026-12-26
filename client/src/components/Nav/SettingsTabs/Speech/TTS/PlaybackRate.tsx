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
    <Row
      id="playback-rate-label"
      label={localize('com_nav_playback_rate')}
      info={localize('com_nav_info_slider_default', { 0: '1' })}
      /* A finger gets a 40px box up to the tablet width; the track and thumb keep their size. */
      slider={
        <Slider
          value={[value]}
          onValueChange={(next) => setPlaybackRate(next[0])}
          onDoubleClick={() => setPlaybackRate(null)}
          min={0.1}
          max={2}
          step={0.1}
          disabled={!textToSpeech}
          aria-labelledby="playback-rate-label"
          className="max-lg:h-10"
        />
      }
    >
      <InputNumber
        value={value}
        disabled={!textToSpeech}
        onChange={(next) => {
          /* Empty field: storing a stand-in would overwrite what is being typed. */
          if (next !== null) {
            setPlaybackRate(Number(next));
          }
        }}
        min={0.1}
        max={2}
        aria-labelledby="playback-rate-label"
        variant="option"
        className="w-12 max-lg:max-h-none max-lg:[&_.rc-input-number-input]:h-10"
      />
    </Row>
  );
}
