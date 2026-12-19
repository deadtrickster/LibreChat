import { RecoilRoot } from 'recoil';
import { fireEvent, render, screen } from '@testing-library/react';
import type { ReactElement } from 'react';
import type { MessageAudioButtonProps } from '@librechat/chat/react';
import { BrowserTTS, ExternalTTS } from '../TTS';

/**
 * Every assistant row mounts one of these, hidden, for its read-aloud button. Until the button
 * is pressed the element must stay without a source: an `<audio autoplay>` given one starts
 * loading it, so a thread of 250 rows that each point at the page made 250 failed media loads
 * each time the rows re-rendered.
 */

/** The speech engines need auth and a speech synthesizer; the element and its ref are real. */
function mockSpeechHook() {
  const useAudioRef = jest.requireActual('~/hooks/Audio/useAudioRef').default;
  const useSpeech = () => ({
    ...useAudioRef({ setIsPlaying: () => undefined }),
    toggleSpeech: jest.fn(),
    isSpeaking: false,
    isLoading: false,
  });
  return { __esModule: true, default: useSpeech };
}

/** The external engine's state, driven per test to draw its play, pause and stop buttons. */
let mockExternalState: Record<string, unknown> = {};
function mockExternalHook() {
  const useAudioRef = jest.requireActual('~/hooks/Audio/useAudioRef').default;
  const useSpeech = () => ({
    ...useAudioRef({ setIsPlaying: () => undefined }),
    ...mockExternalState,
  });
  return { __esModule: true, default: useSpeech };
}

jest.mock('~/hooks/Audio/useTTSBrowser', () => mockSpeechHook());
jest.mock('~/hooks/Audio/useTTSExternal', () => mockExternalHook());
jest.mock('~/hooks/useLocalize', () => ({ __esModule: true, default: () => (key: string) => key }));

const wrap = (ui: ReactElement) => <RecoilRoot>{ui}</RecoilRoot>;

const externalState = (overrides: Record<string, unknown> = {}) => ({
  startSpeech: jest.fn(),
  pauseSpeech: jest.fn(),
  resumeSpeech: jest.fn(),
  stopSpeech: jest.fn(),
  toggleSpeech: jest.fn(),
  isSpeaking: false,
  isManualSpeaking: false,
  isPaused: false,
  isLoading: false,
  ...overrides,
});

const renderExternal = (state: Record<string, unknown>) => {
  mockExternalState = state;
  const props = { index: 0, messageId: 'message-1', content: 'Read this', isLast: true };
  return render(wrap(<ExternalTTS {...props} />));
};

/** jsdom has no object URLs; the element's cleanup revokes its source on unmount. */
const revokeObjectURL = URL.revokeObjectURL;
beforeAll(() => {
  URL.revokeObjectURL = jest.fn();
});
afterAll(() => {
  URL.revokeObjectURL = revokeObjectURL;
});

describe.each([
  ['BrowserTTS', BrowserTTS],
  ['ExternalTTS', ExternalTTS],
])('%s audio element', (_name, TTS) => {
  it('stays without a source across re-renders', () => {
    const props = { index: 0, messageId: 'message-1', content: 'Read this' };
    const { container, rerender } = render(wrap(<TTS {...props} isLast={false} />));
    const audio = container.querySelector('audio');
    expect(audio).not.toBeNull();
    expect(audio?.hasAttribute('src')).toBe(false);

    rerender(wrap(<TTS {...props} isLast={true} />));
    rerender(wrap(<TTS {...props} isLast={false} />));

    expect(container.querySelector('audio')).toBe(audio);
    expect(audio?.hasAttribute('src')).toBe(false);
  });

  it('keeps a source the player assigned', () => {
    const props = { index: 0, messageId: 'message-2', content: 'Read this' };
    const { container, rerender } = render(wrap(<TTS {...props} isLast={false} />));
    const audio = container.querySelector('audio');
    audio?.setAttribute('src', 'blob:speech');

    rerender(wrap(<TTS {...props} isLast={true} />));

    expect(audio?.getAttribute('src')).toBe('blob:speech');
  });
});

describe('ExternalTTS read-aloud controls', () => {
  it('starts playback from the idle button', () => {
    const state = externalState();
    renderExternal(state);

    expect(screen.queryByTitle('com_ui_stop')).toBeNull();
    fireEvent.click(screen.getByTitle('com_ui_read_aloud'));

    expect(state.startSpeech).toHaveBeenCalledTimes(1);
  });

  it('pauses a playing message and stops it from the stop button', () => {
    const state = externalState({ isSpeaking: true, isManualSpeaking: true });
    renderExternal(state);

    const stop = screen.getByTitle('com_ui_stop');
    fireEvent.click(screen.getByTitle('com_ui_pause'));
    expect(state.pauseSpeech).toHaveBeenCalledTimes(1);

    fireEvent.click(stop);
    expect(state.stopSpeech).toHaveBeenCalledTimes(1);
  });

  it('resumes a paused message where it stopped', () => {
    const state = externalState({ isSpeaking: true, isManualSpeaking: true, isPaused: true });
    renderExternal(state);

    fireEvent.click(screen.getByTitle('com_ui_resume'));
    expect(state.resumeSpeech).toHaveBeenCalledTimes(1);
    expect(state.startSpeech).not.toHaveBeenCalled();
    expect(screen.getByTitle('com_ui_stop')).toBeInTheDocument();
  });

  it('cancels a reply still synthesizing from the spinner button', () => {
    const state = externalState({ isSpeaking: true, isLoading: true });
    renderExternal(state);

    expect(screen.getAllByTitle('com_ui_stop')).toHaveLength(1);
    fireEvent.click(screen.getByTitle('com_ui_stop'));
    expect(state.stopSpeech).toHaveBeenCalledTimes(1);
  });

  it('draws the toolbar buttons with distinct test ids', () => {
    const state = externalState({ isSpeaking: true, isManualSpeaking: true });
    mockExternalState = state;
    render(
      wrap(
        <ExternalTTS
          index={0}
          messageId="message-1"
          content="Read this"
          isLast={true}
          renderButton={(props: MessageAudioButtonProps) => (
            <button
              type="button"
              data-testid={props.dataTestId}
              title={props.title}
              onClick={props.onClick}
            >
              {props.icon}
            </button>
          )}
        />,
      ),
    );

    expect(screen.getByTitle('com_ui_pause')).not.toHaveAttribute('data-testid');
    expect(screen.getByTestId('read-aloud-stop-button')).toHaveAccessibleName('com_ui_stop');
    fireEvent.click(screen.getByTestId('read-aloud-stop-button'));
    expect(state.stopSpeech).toHaveBeenCalledTimes(1);
  });
});
