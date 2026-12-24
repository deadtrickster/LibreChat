/**
 * An ```svg fence drawn as a picture: Select to point at its elements (the same chips and
 * hint as a diagram), Edit to change it by hand, Code for the source, and the version strip with
 * Restore. Saves and the model's edits are versions of the same fence.
 */
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Code2, MousePointerClick, PencilRuler } from 'lucide-react';
import { useSetAtom } from 'jotai';
import { useQueryClient } from '@tanstack/react-query';
import { pendingProposalEditsByConvoId } from '@librechat/chat/react';
import {
  QueryKeys,
  buildOperatorEdit,
  containerKey,
  contentVersionText,
  dataService,
  messagePartText,
  restoreLine,
  svgFence,
  svgRoot,
} from 'librechat-data-provider';
import type { TMessage } from 'librechat-data-provider';
import { useMessageContext } from '~/Providers';
import { useLocalize } from '~/hooks';
import { sanitizeSvg } from '~/utils/svg';
import cn from '~/utils/cn';
import { isRouted, useSelection } from '~/selection/store';
import useReanchor from '~/selection/useReanchor';
import { useSelectableSurface } from '~/selection/useSelectableSurface';
import SelectionMenu from '~/selection/SelectionMenu';
import VersionStrip from '~/selection/VersionStrip';
import { reloadContentVersions, useSvgVersions } from '~/selection/useContentVersions';
import {
  SVG_SEL_PATH_ATTR,
  annotateSvg,
  makeSvgDoc,
  pageSvgParser,
  svgSelectable,
} from '~/selection/adapters/svg';
import SvgEditDialog from './SvgEditDialog';

const headerButton =
  'inline-flex min-h-10 items-center gap-1 rounded-md px-2 text-xs text-text-secondary hover:bg-surface-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring-primary sm:min-h-8';

let pendingSeq = 0;

/** This fence's place among the part's svg fences: the first fence with the same source. */
function useBlock(source: string): number {
  const queryClient = useQueryClient();
  const { messageId, partIndex, conversationId } = useMessageContext();
  return useMemo(() => {
    const messages = queryClient.getQueryData<TMessage[]>([QueryKeys.messages, conversationId]);
    const message = messages?.find((one) => one.messageId === messageId);
    if (!message) {
      return 0;
    }
    const text = messagePartText(message, partIndex ?? 0);
    for (let block = 0; block < 50; block++) {
      const fence = svgFence(text, block);
      if (fence == null) {
        break;
      }
      if (fence === source) {
        return block;
      }
    }
    return 0;
  }, [queryClient, conversationId, messageId, partIndex, source]);
}

function SvgCard({ source }: { source: string }) {
  const localize = useLocalize();
  const queryClient = useQueryClient();
  const { messageId, partIndex, conversationId } = useMessageContext();
  const block = useBlock(source);
  const versions = useSvgVersions(conversationId, messageId, partIndex ?? 0, block);
  const current = versions.length + 1;
  const latest = versions[versions.length - 1];
  const currentText = latest?.text ?? source;
  const [viewing, setViewing] = useState<number | null>(null);
  const shown = viewing != null && viewing < current ? viewing : current;
  const shownText =
    shown === current ? currentText : (contentVersionText(source, versions, shown) ?? currentText);
  const [selectMode, setSelectMode] = useState(false);
  const [showCode, setShowCode] = useState(false);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const hostRef = useRef<HTMLDivElement>(null);
  const setPending = useSetAtom(pendingProposalEditsByConvoId(conversationId ?? ''));

  const container = useMemo(
    () => (messageId ? { message: messageId, part: partIndex ?? 0, block } : null),
    [messageId, partIndex, block],
  );
  /* A fence that does not parse as SVG stays code: nothing to select or edit in it. */
  const valid = useMemo(() => svgRoot(pageSvgParser.parse(shownText)) != null, [shownText]);
  const routed = valid && container != null && isRouted(conversationId);
  const selection = useSelection(routed ? conversationId : null);
  const doc = useMemo(
    () => (routed && container ? makeSvgDoc(container, currentText, current) : null),
    [routed, container, currentText, current],
  );
  useReanchor(svgSelectable, doc, selection);
  const surface = useSelectableSurface({
    type: svgSelectable,
    doc,
    selection,
    enabled: selectMode,
  });
  const markup = useMemo(() => sanitizeSvg(annotateSvg(shownText)), [shownText]);
  const name = useMemo(
    () => (doc ? svgSelectable.heading(doc).name : localize('com_ui_svg_drawing')),
    [doc, localize],
  );

  useEffect(() => {
    const root = hostRef.current?.querySelector('svg');
    if (!root) {
      return;
    }
    /* The drawing fits the card whatever size its own attributes ask for. */
    root.style.maxWidth = '100%';
    root.style.maxHeight = '22rem';
    root.style.height = 'auto';
    for (const el of Array.from(root.querySelectorAll(`[${SVG_SEL_PATH_ATTR}]`))) {
      if (
        shown === current &&
        surface.selectedPaths.has(el.getAttribute(SVG_SEL_PATH_ATTR) ?? '')
      ) {
        el.setAttribute('data-sel-on', '');
      } else {
        el.removeAttribute('data-sel-on');
      }
    }
  }, [markup, surface.selectedPaths, shown, current]);

  const stage = useCallback(
    (text: string, send: boolean) => {
      pendingSeq += 1;
      setPending((prev) => [
        ...prev,
        { key: `svg:${messageId}:${block}:${pendingSeq}`, label: text.split('\n')[0], text, send },
      ]);
    },
    [setPending, messageId, block],
  );

  const save = useCallback(
    async (text: string, summary: string) => {
      if (!conversationId || !container || !messageId) {
        throw new Error('this drawing cannot be saved here');
      }
      const result = await dataService.saveSelectionVersion(conversationId, {
        target: containerKey('svg', container),
        base_version: current,
        text,
      });
      await reloadContentVersions(queryClient, conversationId, messageId);
      stage(
        buildOperatorEdit({
          kind: 'image',
          what: 'svg',
          name,
          from: current,
          to: result.version,
          summary,
        }),
        false,
      );
      setViewing(null);
      setEditing(false);
    },
    [conversationId, container, messageId, current, queryClient, stage, name],
  );

  const restore = useCallback(async () => {
    if (!conversationId || !container || !messageId) {
      return;
    }
    setBusy(true);
    try {
      const result = await dataService.restoreSelectionVersion(conversationId, {
        target: containerKey('svg', container),
        version: shown,
      });
      await reloadContentVersions(queryClient, conversationId, messageId);
      stage(
        restoreLine({
          title: `svg "${name}"`,
          restoredFrom: result.restoredFrom,
          to: result.version,
        }),
        true,
      );
      setViewing(null);
    } finally {
      setBusy(false);
    }
  }, [conversationId, container, messageId, shown, queryClient, stage, name]);

  return (
    <div
      className="border-border-light bg-surface-primary-alt my-2 overflow-hidden rounded-lg border font-sans whitespace-normal"
      data-testid="svg-card"
      data-version={current}
    >
      <div className="border-border-light flex flex-wrap items-center gap-1 border-b px-2 py-1">
        <span className="text-text-primary min-w-0 flex-1 truncate text-sm font-medium">
          {name}
        </span>
        {routed && (
          <button
            type="button"
            className={cn(headerButton, selectMode && 'bg-surface-active text-text-primary')}
            aria-pressed={selectMode}
            data-testid="svg-select"
            onClick={() => setSelectMode((on) => !on)}
          >
            <MousePointerClick className="h-3.5 w-3.5" aria-hidden="true" />
            {localize('com_ui_selection_mode')}
          </button>
        )}
        {routed && (
          <button
            type="button"
            className={headerButton}
            data-testid="svg-edit-open"
            onClick={() => {
              setViewing(null);
              setEditing(true);
            }}
          >
            <PencilRuler className="h-3.5 w-3.5" aria-hidden="true" />
            {localize('com_ui_image_edit')}
          </button>
        )}
        <button
          type="button"
          className={cn(headerButton, showCode && 'bg-surface-active text-text-primary')}
          aria-pressed={showCode}
          data-testid="svg-code"
          onClick={() => setShowCode((on) => !on)}
        >
          <Code2 className="h-3.5 w-3.5" aria-hidden="true" />
          {localize('com_ui_svg_code')}
        </button>
      </div>
      {current > 1 && (
        <VersionStrip
          shown={shown}
          current={current}
          busy={busy}
          onStep={(version) => setViewing(version >= current ? null : Math.max(1, version))}
          onRestore={routed ? () => void restore() : undefined}
        />
      )}
      {showCode || !valid ? (
        <pre
          className="text-text-primary max-h-80 overflow-auto p-3 text-xs"
          data-testid="svg-source"
        >
          {shownText}
        </pre>
      ) : (
        <div
          ref={hostRef}
          role="group"
          tabIndex={selectMode ? 0 : -1}
          aria-label={name}
          data-testid="svg-inline"
          data-select-mode={selectMode ? 'true' : undefined}
          className="mermaid-selectable flex max-h-96 justify-center overflow-hidden p-3"
          dangerouslySetInnerHTML={{ __html: markup }}
          {...surface.handlers}
        />
      )}
      <SelectionMenu
        menu={surface.menu}
        onAdd={surface.attach}
        onClear={surface.clearHere}
        onClose={surface.closeMenu}
      />
      {editing && (
        <SvgEditDialog
          name={name}
          source={currentText}
          version={current}
          onSave={save}
          onClose={() => setEditing(false)}
        />
      )}
    </div>
  );
}

export default memo(SvgCard);
