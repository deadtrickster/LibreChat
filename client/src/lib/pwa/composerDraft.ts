import { mainTextareaId } from '@librechat/chat';

/** A rooms composer marks itself while it holds words or pictures, or a line is on its way. */
const ROOM_DRAFT_SELECTOR = '[data-testid="letibot-room-composer"][data-draft="true"]';

/** True while any composer holds something not yet sent: a reload would take it. */
export function composerHasDraft(root: Document = document): boolean {
  if (root.querySelector(ROOM_DRAFT_SELECTOR) != null) {
    return true;
  }
  const composer = root.getElementById(mainTextareaId);
  if (!composer) {
    return false;
  }
  if (composer instanceof HTMLTextAreaElement || composer instanceof HTMLInputElement) {
    return composer.value.trim().length > 0;
  }
  return (composer.textContent ?? '').trim().length > 0;
}
