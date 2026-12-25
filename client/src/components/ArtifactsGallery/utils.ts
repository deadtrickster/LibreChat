import { FORM_FIELD_STYLESHEET } from '~/utils/artifacts';

/** The trigger id the chat gives this artifact (see `Artifact.tsx`), to open it once there. */
export const chatArtifactKey = ({
  identifier,
  type,
  title,
  messageId,
}: {
  identifier: string;
  type: string;
  title: string;
  messageId: string;
}): string =>
  `${identifier || 'lc-no-identifier'}_${type || 'unknown'}_${title || 'untitled'}_${messageId}`
    .replace(/\s+/g, '_')
    .toLowerCase();

const RENDERED = new Set(['text/html', 'image/svg+xml']);

/** HTML and SVG preview in a sandboxed frame; the rest shows as source. */
export const rendersInFrame = (type: string): boolean => RENDERED.has(type.toLowerCase());

const HEAD_EXTRAS = `<meta charset="utf-8"><script src="https://cdn.tailwindcss.com/3.4.17"></script><link rel="stylesheet" href="${FORM_FIELD_STYLESHEET}">`;

/** The frame's document: the artifact's own HTML with the same Tailwind and field styles the pane adds. */
export const previewDocument = (content: string): string => {
  if (/<head[^>]*>/i.test(content)) {
    return content.replace(/<head[^>]*>/i, (head) => `${head}${HEAD_EXTRAS}`);
  }
  return `<!doctype html><html><head>${HEAD_EXTRAS}</head><body>${content}</body></html>`;
};
