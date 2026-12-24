import type { TopicContext } from '~/data-provider/Assistant';
import type { useLocalize } from '~/hooks';

/** "New: …", "Continuing: …" or "One-off": the same words in the sheet, the chat and the guardian view. */
export function contextWords(
  localize: ReturnType<typeof useLocalize>,
  c: Pick<TopicContext, 'label' | 'mode' | 'singleShot'>,
): string {
  if (c.singleShot) {
    return localize('com_assistant_ctx_one_off');
  }
  if (!c.label) {
    return localize('com_assistant_ctx_new');
  }
  return localize(
    c.mode === 'continue' ? 'com_assistant_ctx_continuing' : 'com_assistant_ctx_new_label',
    { 0: c.label },
  );
}
