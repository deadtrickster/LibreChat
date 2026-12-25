import { useContext } from 'react';
import { defaultContext } from '@tanstack/react-query';
import { ChatContext, useMessageContext } from '@librechat/chat/react';
import { LETIBOT_ENDPOINT } from 'librechat-data-provider';
import type { LetibotStatusResponse } from 'librechat-data-provider';
import type { ReactNode } from 'react';
import useStreamPacer, { useSteadyStreaming } from '~/hooks/Messages/useStreamPacer';
import { letibotStatusKey } from '~/data-provider/Letibot/session';

/** A letibot session the person set to Background is not watched live: its text is not paced. */
function useBackgroundSession(): boolean {
  const chat = useContext(ChatContext);
  const queryClient = useContext(defaultContext);
  const endpoint = chat?.conversation?.endpoint as string | undefined;
  const model = chat?.conversation?.model as string | undefined;
  if (queryClient == null || endpoint !== LETIBOT_ENDPOINT || model == null || model === '') {
    return false;
  }
  const status = queryClient.getQueryData<LetibotStatusResponse>(letibotStatusKey(endpoint, model));
  return status?.priority?.set === 'background';
}

/**
 * The text of the part that holds the live reply's cursor, released at a steady pace. Any other
 * part, a finished turn, a stop or a part that a card or a tool row follows shows whole at once.
 */
export default function PacedText({
  text,
  live,
  children,
}: {
  text: string;
  live: boolean;
  children: (text: string) => ReactNode;
}) {
  const { isSubmitting = false, isLatestMessage = false } = useMessageContext();
  const steady = useSteadyStreaming();
  const background = useBackgroundSession();
  const active = steady && live && isSubmitting && isLatestMessage && !background;
  return <>{children(useStreamPacer(text, active))}</>;
}
