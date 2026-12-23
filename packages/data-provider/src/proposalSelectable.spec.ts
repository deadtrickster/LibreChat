import { proposalSelectable } from './proposalSelectable';
import type { ProposalDoc } from './proposalSelectable';

const DOC: ProposalDoc = {
  message: 'm1',
  part: 0,
  id: 'p1',
  kind: 'commit',
  version: 1,
  text: 'Fix the login redirect\n\nThe callback dropped the return path.\n',
};

describe('proposal Selectable (S7)', () => {
  it('lists one span over the whole proposal', () => {
    const [whole] = proposalSelectable.elements(DOC);
    expect(whole).toEqual({
      ref: {
        type: 'proposal',
        container: { message: 'm1', part: 0 },
        version: 1,
        path: 'p1/span/all',
      },
      kind: 'span',
      label: 'commit message p1 v1',
      props: { text: DOC.text },
    });
    expect(proposalSelectable.hitTest(DOC).path).toBe('p1/span/all');
    expect(proposalSelectable.inShape(DOC)).toHaveLength(1);
  });

  it('describes a line range with its quote', () => {
    const element = proposalSelectable.describe(DOC, {
      type: 'proposal',
      container: { message: 'm1', part: 0 },
      version: 1,
      path: 'p1/span/L3-L3',
    });
    expect(element?.props.text).toBe('The callback dropped the return path.');
    expect(element?.ref.selector).toEqual({
      type: 'TextQuoteSelector',
      exact: 'The callback dropped the return path.',
    });
    expect(proposalSelectable.describe(DOC, { ...element!.ref, path: 'p1/span/L3-L9' })).toBeNull();
  });

  it('applies the person replace as the next version', () => {
    const { doc, changed } = proposalSelectable.apply(DOC, [
      { op: 'replace', path: 'p1/span/L1-L1', text: 'Keep the return path through login' },
    ]);
    expect(changed).toEqual(['p1/span/L1-L1']);
    expect(doc.version).toBe(2);
    expect(doc.text).toBe(
      'Keep the return path through login\n\nThe callback dropped the return path.\n',
    );
    expect(() =>
      proposalSelectable.apply(DOC, [{ op: 'replace', path: 'p2/span/all', text: 'x' }]),
    ).toThrow('cannot replace p2/span/all');
  });

  it('reanchors a line range by its quote and marks it stale when gone or repeated', () => {
    const range = proposalSelectable.describe(DOC, {
      type: 'proposal',
      container: { message: 'm1', part: 0 },
      version: 1,
      path: 'p1/span/L3-L3',
    })!.ref;
    const moved = {
      ...DOC,
      version: 2,
      text: `Subject\n\nBody line\n${DOC.text.split('\n')[2]}\n`,
    };
    expect(proposalSelectable.reanchor(range, DOC, moved)).toMatchObject({
      version: 2,
      path: 'p1/span/L4-L4',
    });
    expect(proposalSelectable.reanchor(range, DOC, { ...DOC, version: 2, text: 'gone\n' })).toBe(
      'stale',
    );
    const twice = { ...DOC, version: 2, text: `${DOC.text}${DOC.text}` };
    expect(proposalSelectable.reanchor(range, DOC, twice)).toBe('stale');
    expect(
      proposalSelectable.reanchor(proposalSelectable.hitTest(DOC), DOC, { ...DOC, version: 3 }),
    ).toMatchObject({ version: 3, path: 'p1/span/all' });
  });
});
