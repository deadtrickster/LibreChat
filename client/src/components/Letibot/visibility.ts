import { useEffect, useRef } from 'react';
import { LETIBOT_ENDPOINT } from 'librechat-data-provider';
import { LETIBOT_VISIBILITY_PING_MS, setLetibotVisibility } from '~/data-provider/Letibot/session';

/** Whether the page is in sight right now. A hidden tab is not a person reading, whatever the
 *  window's own focus says, and a window behind another has no one looking at it either. */
const pageVisible = (): boolean => document.visibilityState === 'visible';

/**
 * Say whether this chat is in front of a person, so its session runs at the front of the queue only
 * while somebody is watching and drops back when they leave.
 *
 * The header mounts this, and the header exists only for the chat open in this tab — which is the
 * only chat this page may speak for. Reporting a chat this tab does not show would keep a session
 * interactive that nobody is reading.
 *
 * The report that matters most is the one that says the person left, because that is the word that
 * puts the session's calls at the back. The 60 s refresh is the opposite case: a person who is
 * looking but has not typed, whose grace would otherwise lapse and whose session would fall back.
 */
export function useLetibotVisibilityPing(
  endpoint?: string | null,
  model?: string | null,
  active = true,
): void {
  const isLetibotChat = active && endpoint === LETIBOT_ENDPOINT && model != null && model !== '';
  /** The last word the session was told, so a focus after a focus does not say it twice. The 60 s
   *  refresh ignores it: it is a heartbeat, not new information. */
  const lastSent = useRef<boolean | null>(null);

  useEffect(() => {
    if (!isLetibotChat || endpoint == null || model == null) {
      return;
    }

    const send = (visible: boolean, force = false) => {
      if (!force && lastSent.current === visible) {
        return;
      }
      lastSent.current = visible;
      setLetibotVisibility({ endpoint, model, visible }).catch(() => {
        /* The word did not land. It is not queued: the next event, or the refresh, says it again. */
        lastSent.current = null;
      });
    };

    const onVisibilityChange = () => send(pageVisible());
    const onFocus = () => send(true);
    const onBlur = () => send(false);

    send(pageVisible());
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('focus', onFocus);
    window.addEventListener('blur', onBlur);
    const refresh = setInterval(() => {
      if (pageVisible()) {
        send(true, true);
      }
    }, LETIBOT_VISIBILITY_PING_MS);

    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('blur', onBlur);
      clearInterval(refresh);
      lastSent.current = null;
    };
  }, [isLetibotChat, endpoint, model]);
}

export default useLetibotVisibilityPing;
