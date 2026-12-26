import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import copy from 'copy-to-clipboard';
import { atom, useAtom, useSetAtom } from 'jotai';
import { atomFamily } from 'jotai/utils';
import { useQueryClient } from '@tanstack/react-query';
import { Check, ChevronLeft, ChevronRight, Copy, Pencil, RotateCcw } from 'lucide-react';
import { disabledInkClasses } from '@librechat/client';
import { pendingProposalEditsByConvoId } from '@librechat/chat/react';
import {
  QueryKeys,
  buildOperatorEdit,
  currentProposal,
  parseProposalMeta,
  proposalDone,
  proposalIsCode,
  proposalRestore,
  proposalVersionsFrom,
} from 'librechat-data-provider';
import type {
  ProposalEdit,
  ProposalKind,
  ProposalVersions,
  StoredProposal,
  TMessage,
} from 'librechat-data-provider';
import type { TranslationKeys } from '~/hooks';
import { useSaveProposal } from '~/data-provider/Messages/mutations';
import { useMessageContext } from '~/Providers';
import { useLocalize } from '~/hooks';
import cn from '~/utils/cn';

const iconButton =
  'inline-flex min-h-10 min-w-10 items-center justify-center gap-1 sm:min-h-8 sm:min-w-0 rounded-md px-2 py-1 text-xs font-medium text-text-secondary transition-colors hover:bg-surface-hover hover:text-text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus-subtle';

const KIND_KEY: Record<ProposalKind, TranslationKeys> = {
  commit: 'com_ui_proposal_commit',
  pr: 'com_ui_proposal_pr',
  reply: 'com_ui_proposal_reply',
  config: 'com_ui_proposal_config',
  text: 'com_ui_proposal_text',
  /* A media kind in a text fence is read as text; its own card comes with the media. */
  image: 'com_ui_proposal_text',
  svg: 'com_ui_proposal_text',
  drawio: 'com_ui_proposal_text',
  mermaid: 'com_ui_proposal_text',
  cad: 'com_ui_proposal_text',
};

/** The versions a proposal reached in this session, so a remount (virtualized list, a re-render
 *  of the markdown) keeps them even when the message's stored copy lags. */
const proposalVersionsFamily = atomFamily((_key: string) => atom<ProposalVersions | null>(null));

let pendingSeq = 0;

function storedFor(
  messages: TMessage[] | undefined,
  messageId: string | undefined,
  id: string,
): StoredProposal | null {
  const message = messages?.find((m) => m.messageId === messageId);
  const proposals = message?.metadata?.proposals as Record<string, StoredProposal> | undefined;
  return proposals?.[id] ?? null;
}

interface ProposalCardProps {
  /** The fence body as the markdown renderer hands it over, trailing newline included. */
  text: string;
  /** The fence's info string after `proposal`: `kind=commit id=p1 title="..."`. */
  meta?: string | null;
}

/**
 * A ```proposal fence: text the model offers for the person to accept or edit. Done sends the
 * person's edit (or "accepted unchanged") as their own message, Cancel sends nothing, and every
 * Done or Restore is a new version kept on the message.
 */
export default function ProposalCard({ text, meta }: ProposalCardProps) {
  const localize = useLocalize();
  const context = useMessageContext();
  const queryClient = useQueryClient();
  const save = useSaveProposal();

  const info = useMemo(() => parseProposalMeta(meta), [meta]);
  const id = info.id ?? 'p1';
  const kind = info.kind;
  const original = useMemo(() => text.replace(/\n$/, ''), [text]);
  const { messageId, conversationId } = context;
  const streaming = context.isSubmitting === true && context.isLatestMessage === true;
  const canEdit = !streaming && Boolean(messageId && conversationId);

  const [kept, setKept] = useAtom(proposalVersionsFamily(`${messageId ?? ''}:${id}`));
  const setPending = useSetAtom(pendingProposalEditsByConvoId(conversationId ?? ''));
  const state = useMemo<ProposalVersions>(() => {
    if (kept && kept.versions[0] === original) {
      return kept;
    }
    const messages = conversationId
      ? queryClient.getQueryData<TMessage[]>([QueryKeys.messages, conversationId])
      : undefined;
    return proposalVersionsFrom(original, storedFor(messages, messageId, id));
  }, [kept, original, conversationId, queryClient, messageId, id]);
  const current = currentProposal(state);

  const [viewing, setViewing] = useState<number | null>(null);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [copied, setCopied] = useState(false);
  const editorRef = useRef<HTMLTextAreaElement>(null);

  const shown = viewing ?? current.version;
  const shownText = state.versions[shown - 1] ?? current.text;
  const code = proposalIsCode(kind);
  const kindLabel = localize(KIND_KEY[kind]);

  useLayoutEffect(() => {
    const editor = editorRef.current;
    if (!editing || !editor) {
      return;
    }
    editor.style.height = 'auto';
    editor.style.height = `${editor.scrollHeight + 2}px`;
  }, [editing, draft]);

  const stage = useCallback(
    (next: ProposalVersions, edit: ProposalEdit) => {
      if (next !== state) {
        setKept(next);
        if (conversationId && messageId) {
          save.mutate({
            conversationId,
            messageId,
            id,
            kind,
            version: edit.to,
            text: edit.text,
          });
        }
      }
      const line = buildOperatorEdit(edit);
      pendingSeq += 1;
      setPending((prev) => [
        ...prev,
        {
          key: `${messageId}:${id}:${edit.to}:${pendingSeq}`,
          label: line.split('\n')[0],
          text: line,
          send: true,
        },
      ]);
    },
    [state, setKept, conversationId, messageId, save, id, kind, setPending],
  );

  const startEdit = useCallback(() => {
    setDraft(current.text);
    setViewing(null);
    setEditing(true);
    requestAnimationFrame(() => editorRef.current?.focus());
  }, [current.text]);

  const done = useCallback(() => {
    const step = proposalDone(state, draft, { id, kind });
    stage(step.state, step.edit);
    setEditing(false);
  }, [state, draft, id, kind, stage]);

  const cancel = useCallback(() => {
    setEditing(false);
    setDraft('');
  }, []);

  const restore = useCallback(() => {
    const step = proposalRestore(state, shown, { id, kind });
    if (step) {
      stage(step.state, step.edit);
    }
    setViewing(null);
  }, [state, shown, id, kind, stage]);

  const copyShown = useCallback(() => {
    copy(editing ? draft : shownText, { format: 'text/plain' });
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }, [editing, draft, shownText]);

  const onEditorKey = useCallback(
    (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
      if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        done();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        cancel();
      }
    },
    [done, cancel],
  );

  /* The body reads at the chat's own text size, as a fenced block beside it does. */
  const bodyClass = cn(
    'm-0 max-h-[60vh] overflow-auto px-3 py-2 leading-relaxed text-text-primary',
    'text-[length:var(--markdown-font-size,var(--font-size-base,1rem))]',
    code ? 'font-mono' : 'font-sans',
    kind === 'config' ? 'whitespace-pre' : 'whitespace-pre-wrap break-words',
  );

  return (
    <div
      className="not-prose border-border-medium bg-surface-primary my-2 w-full min-w-0 overflow-hidden rounded-lg border"
      data-testid="proposal-card"
      data-proposal-id={id}
      data-kind={kind}
      data-version={current.version}
      data-editing={editing ? 'true' : 'false'}
    >
      <div className="border-border-light bg-surface-secondary flex flex-wrap items-center gap-1 border-b px-2 py-1">
        <span className="text-text-secondary min-w-0 flex-1 truncate px-1 text-xs font-medium">
          {kindLabel}
          {info.title ? <span className="text-text-primary"> · {info.title}</span> : null}
        </span>
        {state.versions.length > 1 && !editing && (
          <span className="inline-flex items-center" data-testid="proposal-versions">
            <button
              type="button"
              className={cn(iconButton, disabledInkClasses)}
              onClick={() => setViewing(Math.max(1, shown - 1))}
              disabled={shown <= 1}
              aria-label={localize('com_ui_proposal_older')}
              data-testid="proposal-older"
            >
              <ChevronLeft className="size-3.5" aria-hidden="true" />
            </button>
            <span
              className="text-text-secondary min-w-8 text-center text-xs tabular-nums"
              aria-live="polite"
              data-testid="proposal-version"
            >
              {localize('com_ui_proposal_version', { 0: shown })}
            </span>
            <button
              type="button"
              className={cn(iconButton, disabledInkClasses)}
              onClick={() =>
                setViewing(
                  shown + 1 >= current.version ? null : Math.min(current.version, shown + 1),
                )
              }
              disabled={shown >= current.version}
              aria-label={localize('com_ui_proposal_newer')}
              data-testid="proposal-newer"
            >
              <ChevronRight className="size-3.5" aria-hidden="true" />
            </button>
          </span>
        )}
        {state.versions.length === 1 && !editing && (
          <span
            className="text-text-secondary px-1 text-xs tabular-nums"
            data-testid="proposal-version"
          >
            {localize('com_ui_proposal_version', { 0: current.version })}
          </span>
        )}
        {!editing && canEdit && shown < current.version && (
          <button
            type="button"
            className={iconButton}
            onClick={restore}
            data-testid="proposal-restore"
          >
            <RotateCcw className="size-3.5" aria-hidden="true" />
            {localize('com_ui_proposal_restore')}
          </button>
        )}
        {!editing && canEdit && shown === current.version && (
          <button
            type="button"
            className={iconButton}
            onClick={startEdit}
            data-testid="proposal-edit"
          >
            <Pencil className="size-3.5" aria-hidden="true" />
            {localize('com_ui_edit')}
          </button>
        )}
        <button
          type="button"
          className={iconButton}
          onClick={copyShown}
          data-testid="proposal-copy"
        >
          {copied ? (
            <Check className="size-3.5" aria-hidden="true" />
          ) : (
            <Copy className="size-3.5" aria-hidden="true" />
          )}
          {localize(copied ? 'com_ui_copied' : 'com_ui_copy')}
        </button>
      </div>
      {editing ? (
        <div className="flex flex-col">
          <textarea
            ref={editorRef}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={onEditorKey}
            wrap={kind === 'config' ? 'off' : 'soft'}
            spellCheck={!code}
            aria-label={localize('com_ui_proposal_editor', { 0: kindLabel })}
            className={cn(
              bodyClass,
              'bg-surface-primary-alt block w-full resize-none border-0 outline-none focus:ring-0',
            )}
            data-testid="proposal-editor"
          />
          <div className="border-border-light flex flex-wrap items-center justify-end gap-2 border-t px-2 py-1.5">
            <span className="text-text-secondary mr-auto hidden px-1 text-xs sm:inline">
              {localize('com_ui_proposal_keys')}
            </span>
            <button
              type="button"
              className={iconButton}
              onClick={cancel}
              data-testid="proposal-cancel"
            >
              {localize('com_ui_cancel')}
            </button>
            <button
              type="button"
              className="bg-surface-submit hover:bg-surface-submit-hover focus-visible:outline-focus-subtle inline-flex min-h-10 min-w-10 items-center justify-center gap-1 rounded-md px-3 py-1 text-xs font-medium text-white transition-colors focus-visible:outline focus-visible:outline-2 sm:min-h-8 sm:min-w-0"
              onClick={done}
              data-testid="proposal-done"
            >
              <Check className="size-3.5" aria-hidden="true" />
              {localize('com_ui_done')}
            </button>
          </div>
        </div>
      ) : (
        <pre className={bodyClass} data-testid="proposal-body">
          {shownText}
        </pre>
      )}
    </div>
  );
}
