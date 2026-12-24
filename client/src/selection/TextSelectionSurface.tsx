/**
 * Text a person can select with the browser's own selection: an artifact's preview or a reply.
 * A selection inside it that maps onto the source shows "Add to prompt" beside it; pressing that
 * stores the span and attaches it to the next message. Copy, the context menu and the phone's
 * selection handles stay the browser's.
 */
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { MessageSquarePlus } from 'lucide-react';
import { containerKey, contentKey, refKey } from 'librechat-data-provider';
import type { ElementRef, SelectionContainer } from 'librechat-data-provider';
import { makeTextDoc, refFromRange, textSelectable } from './adapters/text';
import type { TextDoc } from './adapters/text';
import { docKey } from './contract';
import { isRouted, useSelection } from './store';
import useReanchor from './useReanchor';
import { useLocalize } from '~/hooks';
import cn from '~/utils/cn';

const SETTLE_MS = 150;
const BUTTON_HEIGHT = 40;
const GAP = 8;
/** Below a selection on a phone the native handles hang down this far. */
const HANDLE_ROOM = 24;
const HIGHLIGHT = 'sel-text';

/** Each piece of text's version: it grows when the text under a container changes. */
const versions = new Map<string, { source: string; version: number }>();

function versionOf(container: SelectionContainer, source: string): number {
  const key = containerKey('text', container);
  const known = versions.get(key);
  if (!known) {
    versions.set(key, { source, version: 1 });
    return 1;
  }
  if (known.source !== source) {
    known.source = source;
    known.version += 1;
  }
  return known.version;
}

/** The ranges added from this page, for the highlight; a reload keeps the chip, not these. */
const addedRanges = new Map<string, Range>();

type Highlights = { set(name: string, value: unknown): void; delete(name: string): void };

function paintHighlights(keys: Set<string>) {
  const highlights = (globalThis.CSS as unknown as { highlights?: Highlights } | undefined)
    ?.highlights;
  const Ctor = (globalThis as unknown as { Highlight?: new (...ranges: Range[]) => unknown })
    .Highlight;
  if (!highlights || !Ctor) {
    return;
  }
  const ranges = [...keys].flatMap((key) => {
    const range = addedRanges.get(key);
    return range && !range.collapsed ? [range] : [];
  });
  if (ranges.length === 0) {
    highlights.delete(HIGHLIGHT);
  } else {
    highlights.set(HIGHLIGHT, new Ctor(...ranges));
  }
}

interface Pending {
  ref: ElementRef;
  range: Range;
}

/** Where the button goes, in the surface's own coordinates: it sits in the surface, so the Tab
 *  key reaches it right after the text, and it scrolls with the text. */
function place(range: Range, root: Element, coarse: boolean): { top: number; left: number } {
  const rects = Array.from(range.getClientRects()).filter((r) => r.width > 0 || r.height > 0);
  const whole = range.getBoundingClientRect();
  const first = rects[0] ?? whole;
  const last = rects[rects.length - 1] ?? whole;
  const width = 160;
  const below = last.bottom + GAP + (coarse ? HANDLE_ROOM : 0);
  const top =
    below + BUTTON_HEIGHT <= window.innerHeight - GAP
      ? below
      : Math.max(GAP, first.top - GAP - BUTTON_HEIGHT - (coarse ? HANDLE_ROOM : 0));
  const left = Math.max(GAP, Math.min(last.right - width / 2, window.innerWidth - width - GAP));
  const origin = root.getBoundingClientRect();
  return { top: top - origin.top, left: left - origin.left };
}

function TextSelectionSurface({
  conversationId,
  container,
  source,
  name,
  enabled = true,
  className,
  children,
}: {
  conversationId?: string | null;
  container: SelectionContainer;
  source: string;
  name: string;
  /** Off while the text is still arriving: a span of a reply being written moves under it. */
  enabled?: boolean;
  className?: string;
  children: ReactNode;
}) {
  const localize = useLocalize();
  const routed = enabled && isRouted(conversationId);
  const selection = useSelection(routed ? conversationId : null);
  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [position, setPosition] = useState<{ top: number; left: number } | null>(null);
  const settle = useRef<ReturnType<typeof setTimeout> | null>(null);
  const containerId = containerKey('text', container);

  const doc = useMemo<TextDoc | null>(
    () =>
      routed && root
        ? makeTextDoc(container, source, name, { version: versionOf(container, source), root })
        : null,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [routed, root, containerId, source, name],
  );
  useReanchor(textSelectable, doc, selection);

  const coarse = useMemo(
    () => typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches,
    [],
  );

  const read = useCallback(() => {
    const native = document.getSelection();
    if (!doc || !root || !native || native.isCollapsed || native.rangeCount === 0) {
      setPending(null);
      return;
    }
    const range = native.getRangeAt(0);
    if (!root.contains(range.commonAncestorContainer)) {
      setPending(null);
      return;
    }
    const ref = refFromRange(doc, range);
    setPending(ref ? { ref, range: range.cloneRange() } : null);
  }, [doc, root]);

  useEffect(() => {
    if (!doc) {
      return;
    }
    const onChange = () => {
      if (settle.current) {
        clearTimeout(settle.current);
      }
      settle.current = setTimeout(read, SETTLE_MS);
    };
    document.addEventListener('selectionchange', onChange);
    /* A selection made while the text was still settling is offered once it can be. */
    onChange();
    return () => {
      document.removeEventListener('selectionchange', onChange);
      if (settle.current) {
        clearTimeout(settle.current);
      }
    };
  }, [doc, read]);

  useEffect(() => {
    if (!pending) {
      setPosition(null);
      return;
    }
    if (!root) {
      return;
    }
    const follow = () => setPosition(place(pending.range, root, coarse));
    follow();
    window.addEventListener('scroll', follow, true);
    window.addEventListener('resize', follow);
    return () => {
      window.removeEventListener('scroll', follow, true);
      window.removeEventListener('resize', follow);
    };
  }, [pending, root, coarse]);

  const live = useMemo(() => {
    if (!doc) {
      return new Set<string>();
    }
    const group = docKey(doc);
    return new Set(
      selection.entries
        .filter((entry) => !entry.stale && contentKey(entry.ref) === group)
        .map((entry) => refKey(entry.ref)),
    );
  }, [doc, selection.entries]);

  useEffect(() => {
    paintHighlights(live);
  }, [live]);

  const add = useCallback(() => {
    if (!doc || !pending) {
      return;
    }
    const described = textSelectable.describe(doc, pending.ref, 'ids');
    addedRanges.set(refKey(pending.ref), pending.range);
    selection.replaceIn(doc, [{ ref: pending.ref, kind: 'span', label: described.label }]);
    selection.setAttached(true);
    setPending(null);
    document.querySelector<HTMLTextAreaElement>('[data-testid="text-input"]')?.focus();
  }, [doc, pending, selection]);

  return (
    <div
      ref={setRoot}
      className={cn('relative', className)}
      data-testid="text-select-surface"
      data-sel-container={containerId}
    >
      {children}
      {pending && position && (
        <button
          type="button"
          data-testid="text-selection-add"
          className="border-border-medium bg-surface-primary text-text-primary hover:bg-surface-hover focus-visible:outline-focus-subtle absolute z-50 flex min-h-10 items-center gap-1.5 rounded-full border px-3 text-sm whitespace-nowrap shadow-lg select-none focus-visible:outline focus-visible:outline-2"
          style={{ top: position.top, left: position.left }}
          /* Pressing must not take the selection away before the click reads it. */
          onPointerDown={(event) => event.preventDefault()}
          onMouseDown={(event) => event.preventDefault()}
          onClick={add}
        >
          <MessageSquarePlus className="size-4" aria-hidden="true" />
          {localize('com_ui_selection_add_text')}
        </button>
      )}
    </div>
  );
}

export default memo(TextSelectionSurface);
