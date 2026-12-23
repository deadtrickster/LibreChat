import React from 'react';
import { cleanup, render } from '@testing-library/react';
import type { LetibotFileDiffContract } from 'librechat-data-provider';
import FileDiff, {
  fileDiffFromContract,
  fileEditsFromParsed,
  fileEditsFromPart,
} from '../FileDiff';
import { parseUnifiedDiff } from '@librechat/chat/components';

afterEach(cleanup);

/**
 * SHARED-UI-PLAN §3.6's fast half for the diff: the same file edit reaching the card through the
 * shape a native `edit_file` part carries and through the shape a remote session's fence carries must
 * draw the same markup. Structure, not pixels — a colour change never trips this, a second diff
 * component always does.
 */

const PATH = 'src/store/index.ts';

/** One replacement, stated the way the head's `letibot-tool` fence states it: snake_case wire. */
const WIRE: LetibotFileDiffContract = {
  path: PATH,
  created: false,
  added: 1,
  removed: 1,
  truncated: false,
  note: '',
  hunks: [
    {
      old_start: 4,
      old_lines: 3,
      new_start: 4,
      new_lines: 3,
      lines: [
        { op: 'context', old: 4, new: 4, text: 'import { open } from "./fs";' },
        { op: 'del', old: 5, new: null, text: 'const db = open(path);' },
        { op: 'add', old: null, new: 5, text: 'const db = open(path, { readonly: true });' },
        { op: 'context', old: 6, new: 6, text: '' },
      ],
    },
  ],
};

/** The same edit as a native `edit_file` call: the preview the row builds from its own args. */
const PREVIEW_DIFF = [
  '--- a/src/store/index.ts',
  '+++ b/src/store/index.ts',
  '@@ -4,3 +4,3 @@',
  ' import { open } from "./fs";',
  '-const db = open(path);',
  '+const db = open(path, { readonly: true });',
  ' ',
].join('\n');

/** The ordered testids of one card, with the two attributes that give a row its meaning. */
function structure(root: HTMLElement): string[] {
  return Array.from(root.querySelectorAll<HTMLElement>('[data-testid]')).map((el) => {
    const id = el.getAttribute('data-testid') ?? '';
    const op = el.getAttribute('data-op');
    const side = el.getAttribute('data-side');
    if (op) {
      return `${id}[${op}]`;
    }
    return side ? `${id}[${side}]` : id;
  });
}

const cardFor = (edit: Parameters<typeof FileDiff>[0]['edit']) => {
  const { container } = render(<FileDiff edit={edit} />);
  return container.querySelector('[data-testid="file-diff"]') as HTMLElement;
};

describe('one diff, whichever chat it arrived in', () => {
  const fence = fileDiffFromContract(WIRE);
  const part = fileEditsFromPart({ type: 'tool_call', edits: [WIRE] })[0];
  // The native preview is one edit for one path, not a list of them.
  const native = fileEditsFromParsed(PATH, parseUnifiedDiff(PREVIEW_DIFF));

  it('draws the same card for the fence contract, the part metadata and the native preview', () => {
    const fromFence = structure(cardFor(fence));
    expect(structure(cardFor(part))).toEqual(fromFence);
    expect(structure(cardFor(native))).toEqual(fromFence);
    // A real structure, not two empty lists agreeing: the header, the path split into its
    // truncatable folders and its name, then the counts.
    expect(fromFence.slice(0, 5)).toEqual([
      'file-diff-header',
      'file-diff-path',
      'file-diff-dir',
      'file-diff-name',
      'file-diff-counts',
    ]);
    expect(fromFence.filter((id) => id.startsWith('file-diff-line'))).toHaveLength(4);
  });

  it('reads the same lines, gutters and counts out of both shapes', () => {
    expect(part.hunks).toEqual(fence.hunks);
    expect(part.path).toBe(PATH);
    expect(native.hunks[0].lines.map((line) => line.op)).toEqual(
      fence.hunks[0].lines.map((line) => line.op),
    );
    expect(native.hunks[0].lines[1]).toEqual(fence.hunks[0].lines[1]);
  });
});
