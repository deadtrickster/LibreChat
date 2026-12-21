import { mainTextareaId } from '@librechat/chat';

/** True while the composer holds text the user has typed but not sent: a reload would take it. */
export function composerHasDraft(root: Document = document): boolean {
  const composer = root.getElementById(mainTextareaId);
  if (!composer) {
    return false;
  }
  if (composer instanceof HTMLTextAreaElement || composer instanceof HTMLInputElement) {
    return composer.value.trim().length > 0;
  }
  return (composer.textContent ?? '').trim().length > 0;
}
