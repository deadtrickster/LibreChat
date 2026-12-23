/**
 * Proposals in the selection registry. The type itself is `proposalSelectable` in the data
 * provider; this wraps it in the client contract. One message part may hold several proposals,
 * so the proposal id is the path's container-local prefix: `p1/span/all`, `p1/span/L1-L3`.
 */
import {
  currentProposal,
  parseElementPath,
  parseProposalMeta,
  proposalKindLabel,
  proposalSelectable,
  proposalVersionsFrom,
} from 'librechat-data-provider';
import type {
  DescribedElement,
  ElementRef,
  ProposalDoc,
  ProposalElementRef,
  SelectionContainer,
  SelectionElement,
  StoredProposal,
  TMessage,
} from 'librechat-data-provider';
import type { Selectable, SelectableDoc } from '../contract';
import type { DocLoader } from '../registry';

export interface ProposalSelectableDoc extends SelectableDoc, ProposalDoc {
  type: 'proposal';
  container: { message: string; part: number };
  local: string;
}

const EXCERPT_LINES = 12;

export function makeProposalDoc(doc: ProposalDoc): ProposalSelectableDoc {
  return {
    ...doc,
    type: 'proposal',
    container: { message: doc.message, part: doc.part },
    local: doc.id,
  };
}

/** Every ```proposal fence of a text, with its info string and body. */
function proposalFences(text: string): { meta: string; body: string }[] {
  return [...text.matchAll(/```proposal([^\n]*)\n([\s\S]*?)```/g)].map((match) => ({
    meta: match[1],
    body: match[2],
  }));
}

function partText(message: TMessage, part: number): string {
  const content = message.content as unknown as { text?: unknown }[] | undefined;
  const text = Array.isArray(content) ? content[part]?.text : undefined;
  if (typeof text === 'string') {
    return text;
  }
  if (text && typeof (text as { value?: unknown }).value === 'string') {
    return (text as { value: string }).value;
  }
  return message.text ?? '';
}

export const proposalSelectableClient: Selectable<ProposalSelectableDoc> &
  DocLoader<ProposalSelectableDoc> = {
  type: 'proposal',
  ops: ['replace'],

  elements(doc) {
    return proposalSelectable.elements(doc) as unknown as SelectionElement[];
  },

  hitTest(doc) {
    return proposalSelectable.hitTest(doc) as ElementRef;
  },

  describe(doc, ref, detail): DescribedElement {
    const element = proposalSelectable.describe(doc, ref as ProposalElementRef);
    if (!element) {
      return { ref, kind: 'span', label: ref.path };
    }
    const text = element.props.text ?? '';
    const first = parseElementPath(ref.path)?.id.match(/^L(\d+)/)?.[1];
    const start = first ? Number(first) : 1;
    const excerpt = text
      .split('\n')
      .slice(0, EXCERPT_LINES)
      .map((line, i): [number, string] => [start + i, line]);
    return {
      ref,
      kind: element.kind,
      label: element.label,
      ...(detail === 'source' ? { excerpt } : {}),
    };
  },

  heading(doc) {
    const kind = proposalKindLabel(doc.kind);
    return { name: `${kind} ${doc.id}`, title: `proposal ${doc.id} (${kind})` };
  },

  reanchor(ref, oldDoc, newDoc) {
    const moved = proposalSelectable.reanchor(ref as ProposalElementRef, oldDoc ?? newDoc, newDoc);
    return moved === 'stale' ? 'stale' : (moved as ElementRef);
  },

  fromMessages(container: SelectionContainer, messages: TMessage[], local?: string) {
    if (!('message' in container) || !local) {
      return null;
    }
    const message = messages.find((one) => one.messageId === container.message);
    if (!message) {
      return null;
    }
    for (const fence of proposalFences(partText(message, container.part))) {
      const info = parseProposalMeta(fence.meta);
      if (info.id !== local) {
        continue;
      }
      const stored = (
        message.metadata as { proposals?: Record<string, StoredProposal> } | undefined
      )?.proposals?.[local];
      const { version, text } = currentProposal(proposalVersionsFrom(fence.body, stored));
      return makeProposalDoc({
        message: container.message,
        part: container.part,
        id: local,
        kind: info.kind,
        version,
        text,
      });
    }
    return null;
  },
};
