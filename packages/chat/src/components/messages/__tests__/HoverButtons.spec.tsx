/**
 * @jest-environment jsdom
 */
import { render, screen } from '@testing-library/react';
import { EModelEndpoint } from 'librechat-data-provider';
import type { TConversation, TMessage } from 'librechat-data-provider';
import type { MessageAudioProps, MessagesHost } from '../../../react/messages/host';
import type { ChatContract } from '../../../react/chat/contract';
import { createMessagesHost } from '../../../__fixtures__/messagesHost';
import { MessagesHostProvider } from '../../../react/messages/host';
import { ChatContext } from '../../../react/chat/context';
import { initEnglish } from '../../../__fixtures__/i18n';
import HoverButtons from '../HoverButtons';

beforeAll(async () => {
  await initEnglish();
});

const conversation = {
  conversationId: 'convo-1',
  endpoint: EModelEndpoint.agents,
} as TConversation;

const question = {
  messageId: 'user-1',
  conversationId: 'convo-1',
  parentMessageId: null,
  isCreatedByUser: true,
  text: 'What is 2 + 2?',
} as TMessage;

const answer = {
  messageId: 'assistant-1',
  conversationId: 'convo-1',
  parentMessageId: 'user-1',
  isCreatedByUser: false,
  text: 'The answer is 4.',
} as TMessage;

function renderButtons(
  overrides: Partial<MessagesHost> = {},
  isSubmitting = false,
  message: TMessage = answer,
  regenerate: () => void = jest.fn(),
) {
  const chat = { index: 0, isSubmitting } as ChatContract;
  return render(
    <ChatContext.Provider value={chat}>
      <MessagesHostProvider host={createMessagesHost(overrides)}>
        <HoverButtons
          index={0}
          isLast={true}
          isEditing={false}
          message={message}
          conversation={conversation}
          enterEdit={jest.fn()}
          regenerate={regenerate}
          handleContinue={jest.fn()}
          copyToClipboard={jest.fn()}
          getCanCopy={() => true}
          latestMessageId={message.messageId}
        />
      </MessagesHostProvider>
    </ChatContext.Provider>,
  );
}

describe('HoverButtons', () => {
  it('draws no read-aloud control when the host renders none', () => {
    renderButtons();

    expect(screen.queryByTestId('read-aloud-button')).toBeNull();
    expect(screen.getByTestId('copy-response-button')).toHaveAccessibleName('Copy to clipboard');
  });

  it('hands the host the spoken text and draws its control as a toolbar button', () => {
    const renderMessageAudio = jest.fn(({ renderButton }: MessageAudioProps) =>
      renderButton?.({ onClick: jest.fn(), title: 'Read aloud', icon: null }),
    );
    renderButtons({ renderMessageAudio });

    expect(renderMessageAudio).toHaveBeenCalledWith(
      expect.objectContaining({ index: 0, messageId: answer.messageId, content: answer.text }),
    );
    expect(screen.getByTestId('read-aloud-button')).toHaveAccessibleName('Read aloud');
  });

  it('offers rerun once the host thread shows the parent is the user turn', () => {
    renderButtons({ useGetMessages: () => () => [question, answer] });

    expect(screen.getByTestId('regenerate-generation-button')).toBeEnabled();
    expect(screen.getByTestId('regenerate-generation-button')).toHaveAccessibleName('Regenerate');
  });

  it('withholds rerun when the host thread holds no parent to replay', () => {
    renderButtons({ useGetMessages: () => () => [answer] });

    expect(screen.queryByTestId('regenerate-generation-button')).toBeNull();
  });

  it('withholds rerun while a queued follow-up is about to start', () => {
    renderButtons({
      useGetMessages: () => () => [question, answer],
      useHasPendingTurn: (conversationId) => conversationId === conversation.conversationId,
    });

    expect(screen.queryByTestId('regenerate-generation-button')).toBeNull();
  });

  it('withholds rerun while the pane is generating', () => {
    renderButtons({ useGetMessages: () => () => [question, answer] }, true);

    expect(screen.queryByTestId('regenerate-generation-button')).toBeNull();
  });

  it('offers Resend on a prompt, which re-runs that same message', () => {
    const regenerate = jest.fn();
    renderButtons({ useGetMessages: () => () => [question, answer] }, false, question, regenerate);

    const resend = screen.getByTestId('resend-prompt-button');
    expect(resend).toHaveAccessibleName('Resend this prompt');
    resend.click();
    expect(regenerate).toHaveBeenCalledTimes(1);
  });

  it('offers no Resend on an answer', () => {
    renderButtons({ useGetMessages: () => () => [question, answer] });

    expect(screen.queryByTestId('resend-prompt-button')).toBeNull();
  });

  it('offers no Resend on a model switch row', () => {
    const row = {
      ...question,
      messageId: 'event-1',
      text: 'Kid switched the model: Model A → Model B',
      metadata: { collabSystem: { kind: 'model' } },
    } as TMessage;
    renderButtons({ useGetMessages: () => () => [question, row] }, false, row);

    expect(screen.queryByTestId('resend-prompt-button')).toBeNull();
  });

  it('conceals Resend while the pane is generating', () => {
    const regenerate = jest.fn();
    renderButtons({ useGetMessages: () => () => [question] }, true, { ...question }, regenerate);

    const resend = screen.queryByTestId('resend-prompt-button');
    if (resend != null) {
      expect(resend).toHaveAttribute('data-concealed', 'true');
      resend.click();
    }
    expect(regenerate).not.toHaveBeenCalled();
  });
});
