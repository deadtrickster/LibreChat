import { useCallback, useEffect, useMemo, useState } from 'react';
import type { MutableRefObject } from 'react';
import { useSetAtom } from 'jotai';
import { useQueryClient } from '@tanstack/react-query';
import { pendingProposalEditsByConvoId } from '@librechat/chat/react';
import { QueryKeys, containerKey } from 'librechat-data-provider';
import type { SelectionContainer, TMessage } from 'librechat-data-provider';
import {
  CELL_ID_ATTR,
  diffDrawio,
  drawioBlockOf,
  drawioEditLine,
  drawioSelectable,
  makeDrawioDoc,
  messagePartText,
  modelOf,
} from '~/selection/adapters/drawio';
import type { DrawioDoc } from '~/selection/adapters/drawio';
import ElementList from '~/selection/ElementList';
import { SelectionMenu, useReanchor, useSelectableSurface, useSelection } from '~/selection';
import DrawioViewer from './DrawioViewer';
import type { DrawioSelectEvent } from './DrawioViewer';
import { useSaveDrawioDiagram } from '~/data-provider';
import { useLocalize } from '~/hooks';

/** Each diagram's version in this tab: a save makes the next one, and a remount keeps it. */
const versions = new Map<string, number>();
let editSeq = 0;

/** A detached stand-in for a cell the frame reported, for the type's `hitTest`. */
function cellTarget(id: string | null): Element | null {
  if (id == null) {
    return null;
  }
  const el = document.createElement('span');
  el.setAttribute(CELL_ID_ATTR, id);
  return el;
}

/** Reports a save the person made; the card calls it from the editor's save as well. */
export type DrawioSavedReport = (previous: string, next: string) => void;

/**
 * The viewer of a diagram that sits in a chat message, with its cells selectable (S3): picks,
 * the menu, the element list, and a drag of selected shapes saved as the person's own edit.
 * Every save the person makes becomes the next version and a line the model gets with the next
 * send.
 */
export default function DrawioSelectView({
  xml,
  conversationId,
  messageId,
  partIndex,
  selectMode,
  height,
  fillContainer,
  reportRef,
  onXml,
}: {
  xml: string;
  conversationId: string;
  messageId: string;
  partIndex: number;
  selectMode: boolean;
  height?: number;
  fillContainer?: boolean;
  reportRef: MutableRefObject<DrawioSavedReport | null>;
  /** The diagram a drag saved, for the card to show until the message catches up. */
  onXml: (xml: string) => void;
}) {
  const localize = useLocalize();
  const queryClient = useQueryClient();
  const save = useSaveDrawioDiagram();
  const [frameModel, setFrameModel] = useState<string | null>(null);
  const [editError, setEditError] = useState<string | null>(null);
  const [resetDrag, setResetDrag] = useState(0);

  const container = useMemo<SelectionContainer>(() => {
    const messages = queryClient.getQueryData<TMessage[]>([QueryKeys.messages, conversationId]);
    const message = messages?.find((one) => one.messageId === messageId);
    const block = message ? drawioBlockOf(messagePartText(message, partIndex), xml) : 0;
    return { message: messageId, part: partIndex, block };
    /* The block is where the diagram was first found; a save keeps it in place. */
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversationId, messageId, partIndex, queryClient]);
  const versionKey = containerKey('drawio', container);
  const [version, setVersion] = useState(() => versions.get(versionKey) ?? 1);

  const selection = useSelection(conversationId);
  const doc = useMemo<DrawioDoc>(() => {
    const model = modelOf(xml) ?? (frameModel ? modelOf(frameModel) : null);
    return makeDrawioDoc(container, xml, { version, model });
  }, [container, xml, frameModel, version]);
  useReanchor(drawioSelectable, doc, selection);
  const surface = useSelectableSurface({
    type: drawioSelectable,
    doc,
    selection,
    enabled: selectMode,
  });
  const ids = useMemo(
    () => [...surface.selectedPaths].map((path) => path.replace(/^cell\//, '')),
    [surface.selectedPaths],
  );
  const elements = useMemo(
    () => (selectMode ? drawioSelectable.elements(doc) : []),
    [selectMode, doc],
  );

  const setPendingEdits = useSetAtom(pendingProposalEditsByConvoId(conversationId));

  const report = useCallback<DrawioSavedReport>(
    (previous, next) => {
      setEditError(null);
      const to = version + 1;
      const before = makeDrawioDoc(container, previous, {
        version,
        model: modelOf(previous) ?? doc.model,
      });
      const after = makeDrawioDoc(container, next, { version: to });
      const line = drawioEditLine(doc.name, version, to, diffDrawio(before, after));
      versions.set(versionKey, to);
      setVersion(to);
      editSeq += 1;
      setPendingEdits((prev) => [
        ...prev,
        {
          key: `drawio:${versionKey}:${to}:${editSeq}`,
          label: line.split('\n')[0],
          text: line,
          send: false,
        },
      ]);
    },
    [container, doc, version, versionKey, setPendingEdits],
  );

  useEffect(() => {
    reportRef.current = report;
    return () => {
      if (reportRef.current === report) {
        reportRef.current = null;
      }
    };
  }, [report, reportRef]);

  /** A selected shape dragged in the viewer is moved in the XML and saved like an editor save. */
  const moveCells = useCallback(
    async (cellIds: string[], dx: number, dy: number) => {
      if (cellIds.length === 0) {
        return;
      }
      try {
        const { doc: next } = drawioSelectable.apply!(
          doc,
          cellIds.map((id) => ({ op: 'move' as const, path: `cell/${id}`, args: { dx, dy } })),
        );
        await save.mutateAsync({ conversationId, messageId, previous: xml, xml: next.xml });
        report(xml, next.xml);
        onXml(next.xml);
      } catch {
        setEditError(localize('com_ui_drawio_edit_failed'));
        setResetDrag((n) => n + 1);
      }
    },
    [doc, save, conversationId, messageId, xml, report, onXml, localize],
  );

  const { pickTarget, menuAt, pressKey } = surface;
  const onEvent = useCallback(
    (event: DrawioSelectEvent) => {
      switch (event.type) {
        case 'model':
          setFrameModel(event.xml);
          return;
        case 'pick':
          pickTarget(cellTarget(event.id), { additive: event.additive });
          return;
        case 'context':
          menuAt(cellTarget(event.id), event.x, event.y, event.touch);
          return;
        case 'key':
          pressKey(event.key);
          return;
        case 'drag':
          void moveCells(event.ids, event.dx, event.dy);
      }
    },
    [pickTarget, menuAt, pressKey, moveCells],
  );

  const viewerSelection = useMemo(
    () => ({ mode: selectMode, ids, onEvent, resetDrag }),
    [selectMode, ids, onEvent, resetDrag],
  );

  return (
    <>
      <DrawioViewer
        xml={xml}
        fillContainer={fillContainer}
        height={height}
        selection={viewerSelection}
      />
      {editError != null && (
        <div
          className="text-text-destructive border-border-light border-t px-3 py-1.5 text-xs"
          role="alert"
          data-testid="drawio-edit-error"
        >
          {editError}
        </div>
      )}
      {selectMode && (
        <ElementList
          elements={elements}
          selected={surface.selectedPaths}
          onToggle={surface.toggle}
          collapsed
        />
      )}
      <SelectionMenu
        menu={surface.menu}
        onAdd={surface.attach}
        onClear={surface.clearHere}
        onClose={surface.closeMenu}
      />
    </>
  );
}
