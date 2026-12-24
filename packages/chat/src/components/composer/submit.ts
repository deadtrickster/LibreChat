export type ComposerSubmitRoute = {
  steering: { duringRunActive: boolean; submitDuringRun: (text: string) => boolean };
  submitMessage: (data: { text: string }) => false | void;
  reset: () => void;
};

/**
 * One route for every submission that originates in the composer, whether
 * typed, dictated, or bound to a shortcut. Composer text is always a prompt: a
 * waiting question or approval is answered only on its card. During a run, a
 * pause included, or while a queued follow-up is about to start, the text
 * steers or queues per the effective action instead of starting a turn that
 * would race the one already owed. `false` means the composer keeps the text,
 * exactly as a refused send does.
 */
export function submitFromComposer(
  route: ComposerSubmitRoute,
  data: { text: string },
): false | void {
  if (route.steering.duringRunActive) {
    if (!route.steering.submitDuringRun(data.text)) {
      return false;
    }
    route.reset();
    return;
  }
  return route.submitMessage(data);
}
