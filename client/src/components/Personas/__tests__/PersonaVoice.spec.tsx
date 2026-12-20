import userEvent from '@testing-library/user-event';
import { render, renderHook, screen } from '@testing-library/react';
import { useSpeechInterrupts } from '../PersonaVoice';

const mockStopAll = jest.fn();
jest.mock('~/hooks/Audio/activeSpeech', () => ({ stopAllSpeech: () => mockStopAll() }));
jest.mock('~/hooks/Audio/personaSpeaker', () => ({
  unlockPersonaAudio: jest.fn(),
  setPersonaPlaybackRate: jest.fn(),
}));
jest.mock('~/hooks/Audio/usePersonaAutoRead', () => ({
  __esModule: true,
  default: jest.fn(),
  usePersonaAutoReadSetting: () => ({ enabled: true }),
  useConversationPersonaVoices: () => ({ home: null, present: [] }),
}));

describe('useSpeechInterrupts', () => {
  test('typing in the composer stops every voice; other fields do not', async () => {
    const user = userEvent.setup();
    renderHook(() => useSpeechInterrupts());
    render(
      <>
        <textarea id="prompt-textarea" aria-label="composer" />
        <input aria-label="search" />
      </>,
    );
    await user.type(screen.getByLabelText('search'), 'x');
    expect(mockStopAll).not.toHaveBeenCalled();
    await user.type(screen.getByLabelText('composer'), 'h');
    expect(mockStopAll).toHaveBeenCalled();
  });
});
