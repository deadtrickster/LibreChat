import React, { useMemo } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ToolPayload } from '@librechat/chat/components';
import { COLLAPSED_ARG_LINES, argsText, formatPayloadBytes } from '@librechat/chat/components';
import { ToolPayloadLoaderContext } from '@librechat/chat/react';
import type { ToolPayloadFull, ToolPayloadLoader } from '@librechat/chat/react';
import { fetchLetibotTool, letibotToolKey, toolRefusal } from '~/data-provider/Letibot/tool';
import type { LetibotToolContract, LetibotToolPayload } from 'librechat-data-provider';

export { COLLAPSED_ARG_LINES, argsText, formatPayloadBytes };

/**
 * A letibot tool fence's panel, drawn by the shared payload component: the fence carries the
 * preview (its arguments and output, and what it cut of them), and the whole call is read lazily
 * through the fork's own route by the call's id, so head-api's key never reaches the browser.
 * Nothing is fetched until the reader presses `Load full`; the answer is cached under the call.
 */
export default function LetibotToolPayload({
  tool,
  endpoint,
  model,
}: {
  tool: LetibotToolContract;
  /** The session the row belongs to: the call is read by its endpoint and model. */
  endpoint?: string;
  model?: string;
}) {
  const queryClient = useQueryClient();
  const session = endpoint ?? '';
  const seat = model ?? '';
  /** The call's own id: what the route reads the whole call by, spilled or merely cut. */
  const ref = tool.id;
  const canRead = ref !== '' && session !== '' && seat !== '';

  const loader = useMemo<ToolPayloadLoader | null>(() => {
    if (!canRead) {
      return null;
    }
    return async (payloadRef: string): Promise<ToolPayloadFull> => {
      try {
        const whole = await queryClient.fetchQuery<LetibotToolPayload>(
          letibotToolKey(session, seat, payloadRef),
          () => fetchLetibotTool(session, seat, payloadRef),
          { staleTime: Infinity, retry: false },
        );
        return {
          args: whole.args,
          output: whole.output,
          ...(whole.output_bytes > 0 ? { bytes: whole.output_bytes } : {}),
          full: whole.full !== false,
        };
      } catch (error) {
        /* head-api's own sentence, or ours, in the one line the panel shows under the control. */
        throw new Error(toolRefusal(error).message);
      }
    };
  }, [canRead, queryClient, session, seat]);

  return (
    <ToolPayloadLoaderContext.Provider value={loader}>
      <ToolPayload
        args={tool.args}
        output={tool.output}
        truncated={tool.args_truncated || tool.output_truncated}
        bytes={tool.output_bytes > 0 ? tool.output_bytes : undefined}
        payloadRef={ref}
        hideOutput={tool.edits.length > 0}
      />
    </ToolPayloadLoaderContext.Provider>
  );
}
