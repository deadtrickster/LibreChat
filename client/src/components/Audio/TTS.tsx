/* eslint-disable jsx-a11y/media-has-caption */
import { useEffect } from 'react';
import { Pause, Play, Square } from 'lucide-react';
import { useRecoilValue } from 'recoil';
import { VolumeIcon, VolumeMuteIcon, Spinner } from '@librechat/client';
import type { TMessageAudio } from '~/common';
import { useLocalize, useTTSBrowser, useTTSExternal } from '~/hooks';
import { logger } from '~/utils';
import store from '~/store';

export function BrowserTTS({
  isLast,
  index,
  messageId,
  content,
  className,
  renderButton,
}: TMessageAudio) {
  const localize = useLocalize();
  const playbackRate = useRecoilValue(store.playbackRate);

  const { toggleSpeech, isSpeaking, isLoading, audioRef } = useTTSBrowser({
    isLast,
    index,
    messageId,
    content,
  });

  const renderIcon = () => {
    if (isLoading === true) {
      return <Spinner className="icon-md-heavy h-[1.125rem] w-[1.125rem]" />;
    }

    if (isSpeaking === true) {
      return <VolumeMuteIcon className="icon-md-heavy h-[1.125rem] w-[1.125rem]" />;
    }

    return <VolumeIcon className="icon-md-heavy h-[1.125rem] w-[1.125rem]" />;
  };

  useEffect(() => {
    const messageAudio = document.getElementById(`audio-${messageId}`) as HTMLAudioElement | null;
    if (!messageAudio) {
      return;
    }
    if (playbackRate != null && playbackRate > 0 && messageAudio.playbackRate !== playbackRate) {
      messageAudio.playbackRate = playbackRate;
    }
  }, [audioRef, isSpeaking, playbackRate, messageId]);

  logger.log(
    'MessageAudio: audioRef.current?.src, audioRef.current',
    audioRef.current?.src,
    audioRef.current,
  );

  const handleClick = () => {
    if (audioRef.current) {
      audioRef.current.muted = false;
    }
    toggleSpeech();
  };

  const title = isSpeaking === true ? localize('com_ui_stop') : localize('com_ui_read_aloud');

  return (
    <>
      {renderButton ? (
        renderButton({
          onClick: handleClick,
          title: title,
          icon: renderIcon(),
          isActive: isSpeaking,
          className,
        })
      ) : (
        <button className={className} onClickCapture={handleClick} type="button" title={title}>
          {renderIcon()}
        </button>
      )}
      <audio
        ref={audioRef}
        controls
        preload="none"
        controlsList="nodownload nofullscreen noremoteplayback"
        className="hidden"
        onError={(error) => {
          logger.error('Error fetching audio:', error);
        }}
        id={`audio-${messageId}`}
        autoPlay
      />
    </>
  );
}

export function ExternalTTS({
  isLast,
  index,
  messageId,
  content,
  className,
  renderButton,
}: TMessageAudio) {
  const localize = useLocalize();
  const playbackRate = useRecoilValue(store.playbackRate);

  const {
    startSpeech,
    pauseSpeech,
    resumeSpeech,
    stopSpeech,
    isSpeaking,
    isManualSpeaking,
    isPaused,
    isLoading,
    audioRef,
  } = useTTSExternal({
    isLast,
    index,
    messageId,
    content,
  });

  const renderIcon = () => {
    if (isLoading === true) {
      return <Spinner className="icon-md-heavy h-[1.125rem] w-[1.125rem]" />;
    }

    if (isPaused === true) {
      return <Play className="icon-md-heavy h-[1.125rem] w-[1.125rem]" />;
    }

    if (isManualSpeaking === true) {
      return <Pause className="icon-md-heavy h-[1.125rem] w-[1.125rem]" />;
    }

    if (isSpeaking === true) {
      return <VolumeMuteIcon className="icon-md-heavy h-[1.125rem] w-[1.125rem]" />;
    }

    return <VolumeIcon className="icon-md-heavy h-[1.125rem] w-[1.125rem]" />;
  };

  const toggleTitle = () => {
    if (isLoading === true) {
      return localize('com_ui_stop');
    }
    if (isPaused === true) {
      return localize('com_ui_resume');
    }
    if (isManualSpeaking === true) {
      return localize('com_ui_pause');
    }
    if (isSpeaking === true) {
      return localize('com_ui_stop');
    }
    return localize('com_ui_read_aloud');
  };

  const handleToggle = () => {
    if (audioRef.current) {
      audioRef.current.muted = false;
    }
    if (isLoading === true) {
      stopSpeech();
      return;
    }
    if (isPaused === true) {
      resumeSpeech();
      return;
    }
    if (isManualSpeaking === true) {
      pauseSpeech();
      return;
    }
    if (isSpeaking === true) {
      stopSpeech();
      return;
    }
    startSpeech();
  };

  /** Stop resets the message's playback; it shows only while this message's audio is active. */
  const showStop = isLoading !== true && (isPaused === true || isManualSpeaking === true);
  const stopIcon = <Square className="icon-md-heavy h-[0.95rem] w-[0.95rem]" />;

  useEffect(() => {
    const messageAudio = document.getElementById(`audio-${messageId}`) as HTMLAudioElement | null;
    if (!messageAudio) {
      return;
    }
    if (playbackRate != null && playbackRate > 0 && messageAudio.playbackRate !== playbackRate) {
      messageAudio.playbackRate = playbackRate;
    }
  }, [audioRef, isSpeaking, playbackRate, messageId]);

  logger.log(
    'MessageAudio: audioRef.current?.src, audioRef.current',
    audioRef.current?.src,
    audioRef.current,
  );

  return (
    <>
      {renderButton ? (
        <>
          {renderButton({
            onClick: handleToggle,
            title: toggleTitle(),
            icon: renderIcon(),
            isActive: isSpeaking === true || isPaused === true,
            className,
          })}
          {showStop === true &&
            renderButton({
              onClick: stopSpeech,
              title: localize('com_ui_stop'),
              icon: stopIcon,
              isActive: false,
              className,
              dataTestId: 'read-aloud-stop-button',
            })}
        </>
      ) : (
        <>
          <button onClickCapture={handleToggle} type="button" title={toggleTitle()}>
            {renderIcon()}
          </button>
          {showStop === true && (
            <button
              onClickCapture={stopSpeech}
              type="button"
              title={localize('com_ui_stop')}
            >
              {stopIcon}
            </button>
          )}
        </>
      )}
      <audio
        ref={audioRef}
        controls
        preload="none"
        controlsList="nodownload nofullscreen noremoteplayback"
        className="hidden"
        onError={(error) => {
          logger.error('Error fetching audio:', error);
        }}
        id={`audio-${messageId}`}
        autoPlay
      />
    </>
  );
}
