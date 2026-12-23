/**
 * Proposals against the Selectable contract (S7, S10): the type lives in the data provider and
 * registers here under its container-local path prefix, so two proposals in one message part
 * are two pieces of content.
 */
import { containerKey, contentKey } from 'librechat-data-provider';
import type { TMessage } from 'librechat-data-provider';
import { makeProposalDoc, proposalSelectableClient } from '../adapters/proposal';
import { describeEntries } from '../describe';
import { getDoc, resetDocs } from '../registry';
import { runSelectableConformance } from '../testkit/conformance';
import '..';

const doc = (text = 'Fix login retry\n\nKeep the session on refresh.\n') =>
  makeProposalDoc({ message: 'm1', part: 0, id: 'p1', kind: 'commit', version: 1, text });

runSelectableConformance(proposalSelectableClient, [
  { name: 'commit message', doc: () => doc(), hitsAnywhere: true },
]);

describe('proposals in the registry', () => {
  beforeEach(() => resetDocs());

  const message = {
    messageId: 'm1',
    text: [
      'Two drafts:',
      '```proposal kind=commit id=p1',
      'Fix login retry',
      '```',
      '```proposal kind=reply id=p2',
      'Thanks, merged.',
      '```',
    ].join('\n'),
    metadata: { proposals: { p2: { kind: 'reply', versions: ['Thanks, merged and deployed.'] } } },
  } as unknown as TMessage;

  it('keeps two proposals of one part apart by their local prefix', () => {
    const a = {
      type: 'proposal',
      container: { message: 'm1', part: 0 },
      version: 1,
      path: 'p1/span/all',
    };
    const b = { ...a, version: 2, path: 'p2/span/all' };
    expect(containerKey(a.type, a.container)).toBe(containerKey(b.type, b.container));
    expect(contentKey(a)).not.toBe(contentKey(b));
  });

  it('loads each proposal from its message at its current version', () => {
    const p1 = getDoc('proposal', { message: 'm1', part: 0 }, [message], 'p1');
    const p2 = getDoc('proposal', { message: 'm1', part: 0 }, [message], 'p2');
    expect(p1).toMatchObject({ local: 'p1', version: 1, text: 'Fix login retry\n' });
    expect(p2).toMatchObject({ local: 'p2', version: 2, text: 'Thanks, merged and deployed.' });
  });

  it('describes a selected proposal for the block under its own heading', () => {
    const groups = describeEntries(
      [
        {
          ref: {
            type: 'proposal',
            container: { message: 'm1', part: 0 },
            version: 2,
            path: 'p2/span/all',
          },
          kind: 'span',
          label: 'reply draft p2 v2',
        },
      ],
      [message],
    );
    expect(groups).toEqual([
      {
        name: 'reply draft p2',
        title: 'proposal p2 (reply draft)',
        version: 2,
        elements: [
          expect.objectContaining({
            label: 'reply draft p2 v2',
            excerpt: [[1, 'Thanks, merged and deployed.']],
          }),
        ],
      },
    ]);
  });
});
