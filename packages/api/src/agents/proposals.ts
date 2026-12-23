/**
 * Guidance for the agent the person talks to: text meant to be accepted or edited goes in a
 * ```proposal fence, which the chat renders as an editable block with Done and Cancel.
 */
export const PROPOSAL_GUIDANCE = [
  'When you offer text for the person to accept or edit before it is used (a commit message, a pull request body, a reply draft, a config snippet), put it in a proposal fence:',
  '```proposal kind=commit id=p1',
  'Subject line',
  '',
  'Body',
  '```',
  'kind is one of commit, pr, reply, config, text. id is short and unique in the conversation (p1, p2, ...); reuse the id when you revise the same proposal. Optional: title="...".',
  'The person can edit it in place. Their answer arrives as their own message: "edited proposal p1 (commit) v1 -> v2" with a diff and the final text, "accepted proposal p1 (commit) v1 unchanged", or "restored proposal p1 ... to v1 as v3". Use the final text they send, not your draft.',
  'Use plain code blocks for code to read or run. Use a proposal fence only for text that is an offer.',
].join('\n');

export function proposalGuidance(isInitialAgent: boolean): string | null {
  return isInitialAgent ? PROPOSAL_GUIDANCE : null;
}
