/**
 * Proposals under the Selectable contract: one span per proposal, `<id>/span/all`, or a line range
 * `<id>/span/L<a>-L<b>`. The id leads the path because one message part may hold several
 * proposals. The only op is the person's replace, which Done performs.
 */
import type { ProposalKind } from './operatorEdit';
import type { SelectionKind, TextQuoteSelector } from './selection';

export type SelectableKind = SelectionKind;

export type ProposalElementRef = {
  type: 'proposal';
  container: { message: string; part: number };
  version: number;
  path: string;
  selector?: TextQuoteSelector;
};

export type ProposalElement = {
  ref: ProposalElementRef;
  kind: SelectableKind;
  label: string;
  props: { text?: string };
};

export type ProposalDoc = {
  message: string;
  part: number;
  id: string;
  kind: ProposalKind;
  version: number;
  text: string;
};

const KIND_LABEL: Record<ProposalKind, string> = {
  commit: 'commit message',
  pr: 'pull request',
  reply: 'reply draft',
  config: 'config',
  text: 'text',
  image: 'picture',
  svg: 'SVG',
  drawio: 'draw.io diagram',
  mermaid: 'mermaid diagram',
  cad: 'CAD part',
};

export function proposalKindLabel(kind: ProposalKind): string {
  return KIND_LABEL[kind];
}

function lines(text: string): string[] {
  const out = text.split('\n');
  if (out.length > 1 && out[out.length - 1] === '') {
    out.pop();
  }
  return out;
}

function parsePath(doc: ProposalDoc, path: string): { from: number; to: number } | null {
  const prefix = `${doc.id}/span/`;
  if (!path.startsWith(prefix)) {
    return null;
  }
  const span = path.slice(prefix.length);
  const count = lines(doc.text).length;
  if (span === 'all') {
    return { from: 1, to: count };
  }
  const match = /^L(\d+)-L(\d+)$/.exec(span);
  if (!match) {
    return null;
  }
  const from = Number(match[1]);
  const to = Number(match[2]);
  return from >= 1 && from <= to && to <= count ? { from, to } : null;
}

function ref(doc: ProposalDoc, path: string, selector?: TextQuoteSelector): ProposalElementRef {
  const out: ProposalElementRef = {
    type: 'proposal',
    container: { message: doc.message, part: doc.part },
    version: doc.version,
    path,
  };
  return selector ? { ...out, selector } : out;
}

function element(doc: ProposalDoc, path: string): ProposalElement | null {
  const range = parsePath(doc, path);
  if (!range) {
    return null;
  }
  const all = path.endsWith('/span/all');
  const text = all
    ? doc.text
    : lines(doc.text)
        .slice(range.from - 1, range.to)
        .join('\n');
  const where = all ? '' : ` lines ${range.from}-${range.to}`;
  return {
    ref: ref(doc, path, all ? undefined : { type: 'TextQuoteSelector', exact: text }),
    kind: 'span',
    label: `${KIND_LABEL[doc.kind]} ${doc.id} v${doc.version}${where}`,
    props: { text },
  };
}

export const proposalSelectable = {
  type: 'proposal' as const,
  ops: ['replace'] as const,

  elements(doc: ProposalDoc): ProposalElement[] {
    const whole = element(doc, `${doc.id}/span/all`);
    return whole ? [whole] : [];
  },

  /** A proposal has no parts to point at: any point is the whole span. */
  hitTest(doc: ProposalDoc): ProposalElementRef {
    return ref(doc, `${doc.id}/span/all`);
  },

  inShape(doc: ProposalDoc): ProposalElementRef[] {
    return [ref(doc, `${doc.id}/span/all`)];
  },

  describe(doc: ProposalDoc, target: ProposalElementRef): ProposalElement | null {
    return target.version === doc.version ? element(doc, target.path) : null;
  },

  /** The person's replace: the span's lines become `text`. */
  apply(
    doc: ProposalDoc,
    edits: Array<{ op: 'replace'; path: string; text: string }>,
  ): { doc: ProposalDoc; changed: string[] } {
    let next = doc;
    const changed: string[] = [];
    for (const edit of edits) {
      const range = parsePath(next, edit.path);
      if (edit.op !== 'replace' || !range) {
        throw new Error(`proposal: cannot ${edit.op} ${edit.path}`);
      }
      const all = lines(next.text);
      const body = [...all.slice(0, range.from - 1), edit.text, ...all.slice(range.to)].join('\n');
      next = { ...next, text: next.text.endsWith('\n') ? `${body}\n` : body };
      changed.push(edit.path);
    }
    return changed.length > 0
      ? { doc: { ...next, version: doc.version + 1 }, changed }
      : { doc, changed };
  },

  /** The whole span always survives; a line range follows its quote while it is unique. */
  reanchor(
    target: ProposalElementRef,
    _old: ProposalDoc,
    next: ProposalDoc,
  ): ProposalElementRef | 'stale' {
    if (target.path === `${next.id}/span/all`) {
      return ref(next, target.path);
    }
    const exact = target.selector?.exact;
    if (exact == null || exact === '') {
      return 'stale';
    }
    const quoted = lines(exact);
    const all = lines(next.text);
    const hits: number[] = [];
    for (let i = 0; i + quoted.length <= all.length; i++) {
      if (quoted.every((line, k) => all[i + k] === line)) {
        hits.push(i + 1);
      }
    }
    if (hits.length !== 1) {
      return 'stale';
    }
    const from = hits[0];
    return ref(next, `${next.id}/span/L${from}-L${from + quoted.length - 1}`, target.selector);
  },
};
