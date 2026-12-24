import {
  foldOperatorEdits,
  buildOperatorEdit,
  currentProposal,
  parseProposalMeta,
  proposalIsMedia,
  proposalDone,
  proposalRestore,
  proposalVersionsFrom,
  storedProposal,
  unifiedDiff,
} from './operatorEdit';

const COMMIT_V1 = 'Fix the login redirect\n\nThe callback dropped the return path.\n';
const COMMIT_V2 = 'Keep the return path through login\n\nThe callback dropped the return path.\n';

describe('parseProposalMeta', () => {
  it('reads kind and id in any order', () => {
    expect(parseProposalMeta('kind=commit id=p1')).toEqual({ kind: 'commit', id: 'p1' });
    expect(parseProposalMeta('id=p2 kind=pr')).toEqual({ kind: 'pr', id: 'p2' });
  });

  it('reads a quoted title', () => {
    expect(parseProposalMeta('kind=reply id=r1 title="Reply to \\"Bob\\""')).toEqual({
      kind: 'reply',
      id: 'r1',
      title: 'Reply to "Bob"',
    });
  });

  it('maps aliases and falls back to text for unknown kinds', () => {
    expect(parseProposalMeta('kind=commit-message id=p1').kind).toBe('commit');
    expect(parseProposalMeta('kind=pull-request id=p1').kind).toBe('pr');
    expect(parseProposalMeta('kind=poem id=p1').kind).toBe('text');
    expect(parseProposalMeta(undefined)).toEqual({ kind: 'text', id: null });
  });

  it('refuses an id that is not a plain token', () => {
    expect(parseProposalMeta('kind=text id=<script>').id).toBeNull();
    expect(parseProposalMeta('kind=text id=' + 'a'.repeat(41)).id).toBeNull();
  });
});

describe('unifiedDiff', () => {
  it('is empty for equal texts', () => {
    expect(unifiedDiff('a\n', 'a\n', { from: 'a', to: 'b' })).toBe('');
  });

  it('writes one hunk around a changed line', () => {
    expect(unifiedDiff(COMMIT_V1, COMMIT_V2, { from: 'p1 v1', to: 'p1 v2' })).toBe(
      [
        '--- p1 v1',
        '+++ p1 v2',
        '@@ -1,3 +1,3 @@',
        '-Fix the login redirect',
        '+Keep the return path through login',
        ' ',
        ' The callback dropped the return path.',
      ].join('\n'),
    );
  });

  it('splits far apart changes into hunks with three lines of context', () => {
    const before = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`).join('\n');
    const after = before.replace('line 2\n', 'line two\n').replace('line 19', 'line nineteen');
    const diff = unifiedDiff(before, after, { from: 'a', to: 'b' });
    expect(diff.match(/^@@ /gm)).toHaveLength(2);
    expect(diff).toContain('@@ -1,5 +1,5 @@');
    expect(diff).toContain('@@ -16,5 +16,5 @@');
  });

  it('handles insertions into and deletions from empty text', () => {
    expect(unifiedDiff('', 'a\nb\n', { from: 'x', to: 'y' })).toBe(
      '--- x\n+++ y\n@@ -0,0 +1,2 @@\n+a\n+b',
    );
    expect(unifiedDiff('a\n', '', { from: 'x', to: 'y' })).toBe('--- x\n+++ y\n@@ -1 +0,0 @@\n-a');
  });
});

describe('buildOperatorEdit', () => {
  it('builds the artifact edit line artifactd callbacks send', () => {
    expect(
      buildOperatorEdit({
        kind: 'artifact',
        id: 'note',
        title: 'Note',
        file: 'note.md',
        url: 'https://chat.example/a/note',
        from: 1,
        to: 2,
        diff: '-old\n+new',
        diffTruncated: true,
      }),
    ).toBe(
      'edited artifact note: Note v1 -> v2\nfile: note.md\nurl: https://chat.example/a/note\n\n-old\n+new\n(diff truncated)',
    );
  });

  it('builds the proposal edit line with its diff and final text', () => {
    const text = buildOperatorEdit({
      kind: 'proposal',
      id: 'p1',
      proposalKind: 'commit',
      action: 'edited',
      from: 1,
      to: 2,
      before: COMMIT_V1,
      text: COMMIT_V2,
    });
    expect(text).toBe(
      [
        'edited proposal p1 (commit) v1 -> v2',
        '',
        '```diff',
        '--- p1 v1',
        '+++ p1 v2',
        '@@ -1,3 +1,3 @@',
        '-Fix the login redirect',
        '+Keep the return path through login',
        ' ',
        ' The callback dropped the return path.',
        '```',
        '',
        'final text:',
        '```text',
        'Keep the return path through login',
        '',
        'The callback dropped the return path.',
        '```',
      ].join('\n'),
    );
  });

  it('fences final text longer than any backtick run inside it', () => {
    const text = buildOperatorEdit({
      kind: 'proposal',
      id: 'c1',
      proposalKind: 'text',
      action: 'restored',
      restoredFrom: 1,
      from: 3,
      to: 4,
      diff: '',
      text: 'run ```make```\n',
    });
    expect(text).toBe(
      'restored proposal c1 (text) to v1 as v4\n\nfinal text:\n````text\nrun ```make```\n````',
    );
  });

  it('says accepted when Done changed nothing', () => {
    expect(
      buildOperatorEdit({
        kind: 'proposal',
        id: 'p1',
        proposalKind: 'commit',
        action: 'accepted',
        from: 1,
        to: 1,
        text: COMMIT_V1,
      }),
    ).toBe('accepted proposal p1 (commit) v1 unchanged');
  });
});

describe('proposal versions (S7, S12)', () => {
  const info = { id: 'p1', kind: 'commit' as const };

  it('starts at the model text and restores what the message stored', () => {
    expect(proposalVersionsFrom(COMMIT_V1)).toEqual({ versions: [COMMIT_V1] });
    expect(proposalVersionsFrom(COMMIT_V1, { versions: [COMMIT_V2, 7 as never] })).toEqual({
      versions: [COMMIT_V1, COMMIT_V2],
    });
  });

  it('makes v2, then v3 from v2, then restores v1 as v4 and edits into v5', () => {
    let state = proposalVersionsFrom(COMMIT_V1);
    const first = proposalDone(state, COMMIT_V2, info);
    expect(first.edit).toMatchObject({ action: 'edited', from: 1, to: 2 });
    state = first.state;

    const second = proposalDone(state, `${COMMIT_V2}Refs: #12\n`, info);
    expect(second.edit).toMatchObject({ action: 'edited', from: 2, to: 3 });
    expect(buildOperatorEdit(second.edit)).toContain('+Refs: #12');
    state = second.state;

    const back = proposalRestore(state, 1, info);
    expect(back?.edit).toMatchObject({ action: 'restored', restoredFrom: 1, from: 3, to: 4 });
    const line = buildOperatorEdit(back!.edit);
    expect(line.split('\n')[0]).toBe('restored proposal p1 (commit) to v1 as v4');
    expect(line).toContain('-Keep the return path through login');
    expect(line).toContain('+Fix the login redirect');
    state = back!.state;
    expect(currentProposal(state)).toEqual({ version: 4, text: COMMIT_V1 });
    expect(storedProposal(state, 'commit')).toEqual({
      kind: 'commit',
      versions: [COMMIT_V2, `${COMMIT_V2}Refs: #12\n`, COMMIT_V1],
    });

    const fifth = proposalDone(state, 'Short subject\n', info);
    expect(fifth.edit).toMatchObject({ action: 'edited', from: 4, to: 5, before: COMMIT_V1 });
  });

  it('accepts unchanged without a new version', () => {
    const state = proposalVersionsFrom(COMMIT_V1);
    const done = proposalDone(state, COMMIT_V1, info);
    expect(done.state).toBe(state);
    expect(done.edit.action).toBe('accepted');
  });

  it('refuses a restore of the current or a missing version', () => {
    const state = proposalVersionsFrom(COMMIT_V1, { versions: [COMMIT_V2] });
    expect(proposalRestore(state, 2, info)).toBeNull();
    expect(proposalRestore(state, 0, info)).toBeNull();
  });
});

describe('foldOperatorEdits', () => {
  it('puts the typed text first and drops empty typed text', () => {
    expect(foldOperatorEdits('ship it', ['accepted proposal p1 (commit) v1 unchanged'])).toBe(
      'ship it\n\naccepted proposal p1 (commit) v1 unchanged',
    );
    expect(foldOperatorEdits('  ', ['a', 'b'])).toBe('a\n\nb');
  });
});

describe('media proposals', () => {
  const media = (
    action: 'accepted' | 'edited' | 'rejected' | 'restored',
    from: number,
    to: number,
    text = '',
  ) =>
    buildOperatorEdit({
      kind: 'proposal',
      id: 'p2',
      proposalKind: 'image',
      action,
      from,
      to,
      text,
      ...(action === 'restored' ? { restoredFrom: 1 } : {}),
    });

  /* The same lines as letibot-wire's corpus, byte for byte. */
  it('names versions and carries no text', () => {
    expect(media('accepted', 2, 3)).toBe('accepted proposal p2 (image) as v3');
    expect(media('edited', 3, 4, 'crop, 2 pen')).toBe(
      'edited proposal p2 (image) v3 -> v4 (crop, 2 pen)',
    );
    expect(media('rejected', 2, 2)).toBe('rejected proposal p2 (image)');
    expect(media('restored', 4, 5)).toBe('restored proposal p2 (image) to v1 as v5');
    expect(
      buildOperatorEdit({
        kind: 'proposal',
        id: 'p1',
        proposalKind: 'commit',
        action: 'rejected',
        from: 1,
        to: 1,
        text: 'Fix the login redirect\n',
      }),
    ).toBe('rejected proposal p1 (commit)');
    expect(foldOperatorEdits('keep the old one', ['rejected proposal p2 (image)'])).toBe(
      'keep the old one\n\nrejected proposal p2 (image)',
    );
  });

  it('reads the media kinds and their aliases; an unknown kind is text', () => {
    expect(parseProposalMeta('kind=image id=p2 title="Street, bicycle"')).toEqual({
      kind: 'image',
      id: 'p2',
      title: 'Street, bicycle',
    });
    expect(parseProposalMeta('kind=draw.io id=d1').kind).toBe('drawio');
    expect(parseProposalMeta('kind=picture').kind).toBe('image');
    expect(parseProposalMeta('kind=video id=v1').kind).toBe('text');
    expect(proposalIsMedia('svg')).toBe(true);
    expect(proposalIsMedia('commit')).toBe(false);
  });

  it("tells the person's own toolbar edit by the picture's name and versions", () => {
    expect(
      buildOperatorEdit({ kind: 'image', name: 'street', from: 1, to: 2, summary: 'crop, pen' }),
    ).toBe('edited image "street" v1 -> v2 (crop, pen)');
    expect(buildOperatorEdit({ kind: 'image', name: 'street', from: 2, to: 3, summary: '' })).toBe(
      'edited image "street" v2 -> v3',
    );
  });
});
