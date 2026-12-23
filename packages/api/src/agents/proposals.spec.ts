import { PROPOSAL_GUIDANCE, proposalGuidance } from './proposals';
import { parseProposalMeta } from 'librechat-data-provider';

describe('proposal guidance', () => {
  it('goes to the agent the person talks to, not to subagents', () => {
    expect(proposalGuidance(true)).toBe(PROPOSAL_GUIDANCE);
    expect(proposalGuidance(false)).toBeNull();
  });

  it('shows a fence the chat parses as a commit proposal', () => {
    const info = /```proposal (.*)/.exec(PROPOSAL_GUIDANCE)?.[1];
    expect(parseProposalMeta(info)).toEqual({ kind: 'commit', id: 'p1' });
    expect(PROPOSAL_GUIDANCE).toContain('accepted proposal p1 (commit) v1 unchanged');
  });
});
