import { useMemo, useState } from 'react';
import type { CSSProperties } from 'react';
import { ContentTypes, SELECTION_EDIT_TOOL } from 'librechat-data-provider';
import type { TMessageContentParts } from 'librechat-data-provider';
import useLocalize from '~/hooks/useLocalize';
import { cn } from '~/utils';
import { useImageVersions, useStoredImage } from './data';

export type ImageEditReport =
  | { kind: 'edited'; picture: string; from: number; version: number }
  | { kind: 'proposed'; picture: string; from: number; proposal: string }
  | { kind: 'failed'; error: string };

const isImageTarget = (args: unknown): boolean => {
  try {
    const parsed = typeof args === 'string' ? JSON.parse(args) : args;
    return /^image:/.test(String((parsed as { target?: unknown })?.target ?? ''));
  } catch {
    return false;
  }
};

/** A picture's `selection_edit` report, or null for any other content or a call still running. */
export function parseImageEditReport(output: unknown, args?: unknown): ImageEditReport | null {
  if (typeof output !== 'string' || output === '') {
    return null;
  }
  let result: Record<string, unknown>;
  try {
    result = JSON.parse(output) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (result?.ok === false) {
    return isImageTarget(args) ? { kind: 'failed', error: String(result.error ?? '') } : null;
  }
  if (result?.ok !== true || result.type !== 'image' || typeof result.picture !== 'string') {
    return null;
  }
  const from = typeof result.from === 'number' ? result.from : 1;
  if (typeof result.proposal === 'string') {
    return { kind: 'proposed', picture: result.picture, from, proposal: result.proposal };
  }
  if (typeof result.version === 'number') {
    return { kind: 'edited', picture: result.picture, from, version: result.version };
  }
  return null;
}

const toggle =
  'rounded-md px-2 py-1 text-xs text-text-secondary hover:bg-surface-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring-primary max-md:min-h-10 pointer-coarse:min-h-10';

/**
 * The model's picture edit in its own reply: the new version (or the proposal) with the version
 * it started from one tap away. The picture itself may sit far up the chat.
 */
function ImageEditCard({
  conversationId,
  report,
}: {
  conversationId: string;
  report: ImageEditReport;
}) {
  const localize = useLocalize();
  const [before, setBefore] = useState(false);
  const picture = report.kind === 'failed' ? undefined : report.picture;
  const { data } = useImageVersions(conversationId);
  const history = picture ? data?.[picture] : undefined;
  const base = history?.versions.find((one) => one.version === (report as { from?: number }).from);
  let after: { sha: string; w: number; h: number } | undefined;
  const proposal =
    report.kind === 'proposed'
      ? history?.proposals?.find((one) => one.id === report.proposal)
      : undefined;
  if (report.kind === 'edited') {
    after = history?.versions.find((one) => one.version === report.version);
  } else {
    after = proposal;
  }
  /* The proposal's answer, once given; the card no longer asks for it then. */
  const decided = proposal?.state === 'proposed' ? undefined : proposal?.state;
  const shown = before ? base : after;
  /* A stored v1 has the original's pixels too, so both sides load the same way. */
  const src = useStoredImage(conversationId, shown?.sha);
  /* The versions list may predate the edit; it is read again until the edit shows up. */
  useImageVersions(conversationId, picture != null && !after);

  if (report.kind === 'failed') {
    return (
      <div
        role="alert"
        data-testid="selection-edit-picture-failed"
        className="border-border-light text-text-warning my-2 max-w-md rounded-xl border px-3 py-2 text-sm"
      >
        {localize('com_ui_image_edit_result_failed', { 0: report.error })}
      </div>
    );
  }
  let title: string;
  if (report.kind === 'edited') {
    title = localize('com_ui_image_edit_result', { 0: report.from, 1: report.version });
  } else if (decided === 'accepted') {
    title = localize('com_ui_image_edit_result_accepted', {
      0: report.from,
      1: proposal?.version ?? report.from + 1,
    });
  } else if (decided === 'rejected') {
    title = localize('com_ui_image_edit_result_rejected', { 0: report.from });
  } else {
    title = localize('com_ui_image_edit_result_proposed', { 0: report.from });
  }
  const w = shown?.w ?? after?.w ?? 4;
  const h = shown?.h ?? after?.h ?? 3;
  return (
    <figure
      data-testid="selection-edit-picture"
      data-kind={report.kind}
      data-state={decided}
      data-version={report.kind === 'edited' ? report.version : undefined}
      className="border-border-light bg-surface-secondary my-2 w-full max-w-md overflow-hidden rounded-xl border"
    >
      <div className="flex items-center gap-2 px-3 py-1.5 text-sm">
        <span className="text-text-primary min-w-0 truncate font-medium">{title}</span>
        <span className="ms-auto flex shrink-0 gap-1" role="group" aria-label={title}>
          {[true, false].map((one) => (
            <button
              key={String(one)}
              type="button"
              aria-pressed={before === one}
              data-testid={one ? 'selection-edit-picture-before' : 'selection-edit-picture-after'}
              className={cn(toggle, before === one && 'bg-surface-active text-text-primary')}
              onClick={() => setBefore(one)}
            >
              {localize(one ? 'com_ui_image_proposal_before' : 'com_ui_image_proposal_after')}
            </button>
          ))}
        </span>
      </div>
      <div
        className="bg-surface-primary aspect-[var(--edit-picture-ratio)] max-h-[60vh]"
        style={{ '--edit-picture-ratio': `${w} / ${h}` } as CSSProperties}
      >
        {src && (
          <img
            src={src}
            alt={title}
            width={w}
            height={h}
            data-testid="selection-edit-picture-img"
            className="block h-full w-full object-contain"
          />
        )}
      </div>
      {report.kind === 'proposed' && proposal != null && decided == null && (
        <figcaption className="text-text-secondary px-3 py-1.5 text-xs">
          {localize('com_ui_image_edit_result_review')}
        </figcaption>
      )}
    </figure>
  );
}

/** One card per picture edit the message's `selection_edit` calls made or failed to make. */
export function ImageEditCards({
  content,
  conversationId,
}: {
  content?: (TMessageContentParts | undefined)[] | null;
  conversationId?: string | null;
}) {
  const reports = useMemo(() => {
    if (!Array.isArray(content)) {
      return [];
    }
    const out: { index: number; report: ImageEditReport }[] = [];
    content.forEach((part, index) => {
      if (part?.type !== ContentTypes.TOOL_CALL) {
        return;
      }
      const call = part[ContentTypes.TOOL_CALL] as {
        name?: string;
        output?: unknown;
        args?: unknown;
      };
      if (call?.name !== SELECTION_EDIT_TOOL) {
        return;
      }
      const report = parseImageEditReport(call.output, call.args);
      if (report) {
        out.push({ index, report });
      }
    });
    return out;
  }, [content]);
  if (!conversationId || reports.length === 0) {
    return null;
  }
  return (
    <>
      {reports.map(({ index, report }) => (
        <ImageEditCard key={index} conversationId={conversationId} report={report} />
      ))}
    </>
  );
}
