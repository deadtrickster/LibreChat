/**
 * The person's own edit of something the chat shows, as the prompt line the model receives.
 * Artifact edits (artifactd callbacks) and proposal edits (the editable block in a message) are
 * built here, so both read the same way and the TUI can match the bytes.
 */

export const PROPOSAL_KINDS = ['commit', 'pr', 'reply', 'config', 'text'] as const;
export type ProposalKind = (typeof PROPOSAL_KINDS)[number];

const KIND_ALIASES: Record<string, ProposalKind> = {
  'commit-message': 'commit',
  'pull-request': 'pr',
  'pr-body': 'pr',
  email: 'reply',
  message: 'reply',
};

const PROPOSAL_ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,39}$/;

export type ProposalInfo = {
  kind: ProposalKind;
  /** Null when the fence names none or an invalid one. */
  id: string | null;
  title?: string;
};

/** Code and config read in monospace without wrapping; prose wraps. */
export function proposalIsCode(kind: ProposalKind): boolean {
  return kind === 'commit' || kind === 'config';
}

/** `kind=<kind> id=<id> title="..."` from a ```proposal fence's info string, in any order. */
export function parseProposalMeta(meta?: string | null): ProposalInfo {
  const fields: Record<string, string> = {};
  const pattern = /([A-Za-z_][\w-]*)=(?:"((?:[^"\\]|\\.)*)"|'([^']*)'|(\S+))/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(meta ?? '')) != null) {
    const value = match[2] != null ? match[2].replace(/\\(.)/g, '$1') : (match[3] ?? match[4]);
    fields[match[1].toLowerCase()] = value;
  }
  const rawKind = (fields.kind ?? '').toLowerCase();
  const kind = (PROPOSAL_KINDS as readonly string[]).includes(rawKind)
    ? (rawKind as ProposalKind)
    : (KIND_ALIASES[rawKind] ?? 'text');
  const id = fields.id != null && PROPOSAL_ID.test(fields.id) ? fields.id : null;
  const title = fields.title?.trim();
  return title ? { kind, id, title } : { kind, id };
}

function splitLines(text: string): string[] {
  if (text === '') {
    return [];
  }
  const lines = text.split('\n');
  if (lines[lines.length - 1] === '') {
    lines.pop();
  }
  return lines;
}

type Op = { op: ' ' | '-' | '+'; line: string };

/** Above this many cells the diff is one hunk that replaces everything. */
const MAX_LCS_CELLS = 4_000_000;

function lineOps(a: string[], b: string[]): Op[] {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) {
    start++;
  }
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const head: Op[] = a.slice(0, start).map((line) => ({ op: ' ', line }));
  const tail: Op[] = a.slice(endA).map((line) => ({ op: ' ', line }));
  const midA = a.slice(start, endA);
  const midB = b.slice(start, endB);
  const n = midA.length;
  const m = midB.length;
  const mid: Op[] = [];
  if (n * m > MAX_LCS_CELLS) {
    midA.forEach((line) => mid.push({ op: '-', line }));
    midB.forEach((line) => mid.push({ op: '+', line }));
    return [...head, ...mid, ...tail];
  }
  const width = m + 1;
  const lcs = new Uint32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i * width + j] =
        midA[i] === midB[j]
          ? lcs[(i + 1) * width + j + 1] + 1
          : Math.max(lcs[(i + 1) * width + j], lcs[i * width + j + 1]);
    }
  }
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && midA[i] === midB[j]) {
      mid.push({ op: ' ', line: midA[i] });
      i++;
      j++;
    } else if (i < n && (j >= m || lcs[(i + 1) * width + j] >= lcs[i * width + j + 1])) {
      mid.push({ op: '-', line: midA[i] });
      i++;
    } else {
      mid.push({ op: '+', line: midB[j] });
      j++;
    }
  }
  return [...head, ...mid, ...tail];
}

function hunkRange(start: number, count: number): string {
  const first = count === 0 ? start : start + 1;
  return count === 1 ? `${first}` : `${first},${count}`;
}

/** A unified diff of two texts by line, `context` lines around each change. Empty when equal. */
export function unifiedDiff(
  before: string,
  after: string,
  labels: { from: string; to: string },
  context = 3,
): string {
  if (before === after) {
    return '';
  }
  const ops = lineOps(splitLines(before), splitLines(after));
  const changed = ops.map((op, index) => (op.op === ' ' ? -1 : index)).filter((i) => i >= 0);
  const out = [`--- ${labels.from}`, `+++ ${labels.to}`];
  if (changed.length === 0) {
    /* Same lines, different trailing newline. */
    out.push('@@ -1 +1 @@', '\\ trailing newline changed');
    return out.join('\n');
  }
  const groups: Array<[number, number]> = [];
  for (const index of changed) {
    const last = groups[groups.length - 1];
    if (last && index - last[1] <= context * 2 + 1) {
      last[1] = index;
    } else {
      groups.push([index, index]);
    }
  }
  const aLineAt: number[] = [];
  const bLineAt: number[] = [];
  let aLine = 0;
  let bLine = 0;
  for (const op of ops) {
    aLineAt.push(aLine);
    bLineAt.push(bLine);
    if (op.op !== '+') {
      aLine++;
    }
    if (op.op !== '-') {
      bLine++;
    }
  }
  for (const [first, last] of groups) {
    const from = Math.max(0, first - context);
    const to = Math.min(ops.length - 1, last + context);
    const slice = ops.slice(from, to + 1);
    const aCount = slice.filter((op) => op.op !== '+').length;
    const bCount = slice.filter((op) => op.op !== '-').length;
    out.push(
      `@@ -${hunkRange(aLineAt[from], aCount)} +${hunkRange(bLineAt[from], bCount)} @@`,
      ...slice.map((op) => `${op.op}${op.line}`),
    );
  }
  return out.join('\n');
}

/** A fence that no backtick run inside `body` can close. */
function fenced(body: string, info: string): string {
  const longest = Math.max(2, ...(body.match(/`+/g) ?? []).map((run) => run.length));
  const fence = '`'.repeat(longest + 1);
  return `${fence}${info}\n${body.replace(/\n$/, '')}\n${fence}`;
}

export type ArtifactEdit = {
  kind: 'artifact';
  id: string;
  title?: string;
  file?: string;
  url?: string;
  from?: number | string;
  to?: number | string;
  diff?: string;
  diffTruncated?: boolean;
};

export type ProposalEdit = {
  kind: 'proposal';
  id: string;
  proposalKind: ProposalKind;
  /** `edited`: a new version; `accepted`: Done with no change; `reverted`: back to an older one. */
  action: 'edited' | 'accepted' | 'reverted';
  from: number;
  to: number;
  /** The final text: the version the person left the proposal at. */
  text: string;
  /** For `edited`; built from the two versions when absent. */
  diff?: string;
  before?: string;
};

export type OperatorEdit = ArtifactEdit | ProposalEdit;

function present(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function artifactLine(edit: ArtifactEdit): string {
  const title = present(edit.title) ? edit.title.trim() : edit.file || 'artifact';
  const lines = [
    `edited artifact ${edit.id ?? ''}: ${title} v${edit.from ?? '?'} -> v${edit.to ?? '?'}`,
  ];
  if (present(edit.file)) {
    lines.push(`file: ${edit.file}`);
  }
  if (present(edit.url)) {
    lines.push(`url: ${edit.url}`);
  }
  lines.push('', String(edit.diff ?? ''));
  if (edit.diffTruncated) {
    lines.push('(diff truncated)');
  }
  return lines.join('\n');
}

function proposalLine(edit: ProposalEdit): string {
  const name = `proposal ${edit.id} (${edit.proposalKind})`;
  if (edit.action === 'accepted') {
    return `accepted ${name} v${edit.to} unchanged`;
  }
  const final = `final text:\n${fenced(edit.text, 'text')}`;
  if (edit.action === 'reverted') {
    return `reverted ${name} v${edit.from} -> v${edit.to}\n\n${final}`;
  }
  const diff =
    edit.diff ??
    unifiedDiff(edit.before ?? '', edit.text, {
      from: `${edit.id} v${edit.from}`,
      to: `${edit.id} v${edit.to}`,
    });
  return `edited ${name} v${edit.from} -> v${edit.to}\n\n${fenced(diff, 'diff')}\n\n${final}`;
}

/** The line the model receives as the person's own message for one edit. */
export function buildOperatorEdit(edit: OperatorEdit): string {
  return edit.kind === 'artifact' ? artifactLine(edit) : proposalLine(edit);
}

/** Typed text first, then each staged edit, as one prompt. */
export function foldOperatorEdits(typed: string, edits: readonly string[]): string {
  return [typed.trim() === '' ? '' : typed, ...edits].filter((part) => part !== '').join('\n\n');
}

/**
 * The versions of one proposal. `versions[0]` is v1, the model's text; later ones are the
 * person's. `current` is the 1-based version the proposal is at now.
 */
export type ProposalVersions = { versions: string[]; current: number };

/** What a message keeps for one proposal under `metadata.proposals[id]`: v2 onward. */
export type StoredProposal = { kind?: ProposalKind; versions: string[]; current: number };

export function proposalVersionsFrom(
  original: string,
  stored?: Partial<StoredProposal> | null,
): ProposalVersions {
  const later = Array.isArray(stored?.versions)
    ? stored.versions.filter((v): v is string => typeof v === 'string')
    : [];
  const versions = [original, ...later];
  const current = Number(stored?.current);
  return {
    versions,
    current: Number.isInteger(current) && current >= 1 && current <= versions.length ? current : 1,
  };
}

export function storedProposal(state: ProposalVersions, kind: ProposalKind): StoredProposal {
  return { kind, versions: state.versions.slice(1), current: state.current };
}

/** Done: a new version when the text changed, otherwise an acceptance of the current one. */
export function proposalDone(
  state: ProposalVersions,
  text: string,
  info: { id: string; kind: ProposalKind },
): { state: ProposalVersions; edit: ProposalEdit } {
  const before = state.versions[state.current - 1] ?? '';
  if (text === before) {
    return {
      state,
      edit: {
        kind: 'proposal',
        id: info.id,
        proposalKind: info.kind,
        action: 'accepted',
        from: state.current,
        to: state.current,
        text,
      },
    };
  }
  const versions = [...state.versions, text];
  const to = versions.length;
  return {
    state: { versions, current: to },
    edit: {
      kind: 'proposal',
      id: info.id,
      proposalKind: info.kind,
      action: 'edited',
      from: state.current,
      to,
      text,
      before,
    },
  };
}

/** Revert: the proposal goes back to an older version, which stays the same number. */
export function proposalRevert(
  state: ProposalVersions,
  version: number,
  info: { id: string; kind: ProposalKind },
): { state: ProposalVersions; edit: ProposalEdit } | null {
  if (!Number.isInteger(version) || version < 1 || version > state.versions.length) {
    return null;
  }
  if (version === state.current) {
    return null;
  }
  return {
    state: { versions: state.versions, current: version },
    edit: {
      kind: 'proposal',
      id: info.id,
      proposalKind: info.kind,
      action: 'reverted',
      from: state.current,
      to: version,
      text: state.versions[version - 1],
    },
  };
}
